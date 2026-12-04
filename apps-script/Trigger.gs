/**
 * Disparador del Strava sync — presiona el botón "Run workflow" de
 * AlbeiroS/training_plan a las 9 a.m., 2 p.m. y 8 p.m. hora de Houston.
 *
 * Por qué existe: GitHub arranca los trabajos programados "cuando puede" (en esta
 * cuenta, de 8 a 12 horas tarde). Un trabajo lanzado por la API arranca en segundos.
 * El cron del workflow queda solo de respaldo.
 *
 * Instalación (una vez):
 *   1. Pega este archivo como uno NUEVO (Trigger.gs) en el Apps Script del Sheet,
 *      al lado de Code.gs. No hace falta volver a desplegar la web app: los
 *      disparadores corren el código guardado, no la versión desplegada.
 *   2. Configuración del proyecto (⚙) → Propiedades del script → agregar
 *      GITHUB_DISPATCH_TOKEN = un token fine-grained de GitHub con acceso SOLO a
 *      training_plan y el permiso "Actions: Read and write". Nada más.
 *   3. Corre instalarDisparadores() una vez (pide autorización la primera vez).
 *   4. Corre probarDisparo() y mira que aparezca una corrida en GitHub → Actions.
 *
 * Si algo falla (token vencido, sin permiso), la función lanza un error y Google
 * te manda un correo. En Disparadores (⏰) puedes pedir que avise "inmediatamente".
 * El token se ve en las propiedades del script: quien pueda editar este script
 * puede leerlo. Por eso solo debe tener permiso sobre Actions de un repo.
 */

var GH_REPO     = 'AlbeiroS/training_plan';
var GH_WORKFLOW = 'strava-sync.yml';
var GH_HOURS    = [9, 14, 20];             // 9 a.m., 2 p.m., 8 p.m.
var GH_TZ       = 'America/Chicago';       // hora de Houston, con cambio de horario incluido

/** Lo que corren los disparadores. Reintenta una vez si GitHub falla de su lado. */
function dispararStravaSync() {
  var token = PropertiesService.getScriptProperties().getProperty('GITHUB_DISPATCH_TOKEN');
  if (!token) throw new Error('Falta GITHUB_DISPATCH_TOKEN en Configuración del proyecto → Propiedades del script.');

  var url = 'https://api.github.com/repos/' + GH_REPO + '/actions/workflows/' + GH_WORKFLOW + '/dispatches';
  var opts = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    payload: JSON.stringify({ ref: 'main' }),
    muteHttpExceptions: true
  };

  var code = 0, text = '';
  for (var intento = 1; intento <= 2; intento++) {
    try {
      var r = UrlFetchApp.fetch(url, opts);
      code = r.getResponseCode();
      text = r.getContentText();
    } catch (e) {
      code = 0; text = String(e);
    }
    if (code === 204) { console.log('Strava sync lanzado (intento ' + intento + ').'); return; }
    if (code && code < 500) break;           // 4xx: reintentar no lo arregla
    Utilities.sleep(30000);
  }
  var pista = code === 401 ? ' — el token está mal o venció.'
            : code === 403 || code === 404 ? ' — el token no tiene "Actions: Read and write" sobre training_plan.'
            : '';
  throw new Error('GitHub respondió HTTP ' + code + pista + ' ' + text.slice(0, 300));
}

/** Crea los tres disparadores diarios. Se puede volver a correr: borra los anteriores. */
function instalarDisparadores() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dispararStravaSync') ScriptApp.deleteTrigger(t);
  });
  GH_HOURS.forEach(function (h) {
    ScriptApp.newTrigger('dispararStravaSync')
      .timeBased().everyDays(1).atHour(h).nearMinute(0).inTimezone(GH_TZ)
      .create();
  });
  console.log('Listo: disparadores diarios a las ' + GH_HOURS.join(', ') + ' h (' + GH_TZ + ').');
}

/** Prueba a mano: lanza un sync ahora mismo. */
function probarDisparo() {
  dispararStravaSync();
  console.log('Revisa GitHub → Actions → Strava sync: debe aparecer una corrida "workflow_dispatch".');
}
