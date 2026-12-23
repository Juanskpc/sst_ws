// 23-dic-2026 · Colmena: casillas propias de la asesoría y de la capacitación.
// La subida va por el portal real con una orden DESECHABLE. Solo jdd_dev.
//   node --import tsx scripts/verificar-soportes-colmena.mjs
import 'dotenv/config';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
if (!/jdd_dev/.test(process.env.DATABASE_URL ?? '')) throw new Error('Solo contra jdd_dev.');
process.env.EMAIL_DRIVER = 'console';
const { pool } = await import('../src/config/db.js');
const { storage } = await import('../src/services/storage.service.js');
const { errorHandler } = await import('../src/middleware/error.js');
const { default: rutas } = await import('../src/routes/index.js');
const { entregaDeLaOrden } = await import('../src/services/entrega-arl.service.js');
const { casillasACongelar, casillasDeOrden, etiquetasObligatorias } = await import('../src/services/soportes.service.js');

let fallos = 0;
const igual = (a, b, t) => { const c = JSON.stringify(a) === JSON.stringify(b); if (!c) fallos++; console.log((c ? 'OK   ' : 'FAIL ') + t + (c ? '' : ' → ' + JSON.stringify(a))); };
const entrega = (letra, titulo = '', arl_nombre = 'Colmena') => entregaDeLaOrden({ arl_nombre, tipo_servicio_arl: letra, tipo_actividad: titulo, modalidad_ejecucion: 'PRESENCIAL', horas_asignadas: 2 });

const ase = entrega('A'), cap = entrega('C');
const ASE = ['informe_a', 'informe_b', 'orden_servicio', 'seguridad_social:opcional'];
const CAP = ['registro_asistencia', 'orden_servicio', 'evaluacion', 'evidencias', 'seguridad_social:opcional'];
igual(casillasACongelar(ase), ASE, 'asesoría: sus cuatro casillas, en el orden pedido');
igual(ase.formatos, ['prestacionColmena', 'informeColmenaA', 'informeColmenaB'], 'asesoría: no se envía el registro de asistencia');
igual(casillasACongelar(cap), CAP, 'capacitación: sus cinco casillas, en el orden pedido');
igual(cap.formatos, ['prestacionColmena', 'asistenciaColmena', 'evaluacionColmena'], 'capacitación: los mismos formatos de antes');
igual(casillasDeOrden(CAP).filter((c) => c.opcional).map((c) => c.etiqueta), ['Registro fotográfico / evidencias', 'Seguridad social'], 'capacitación: opcionales');
igual(etiquetasObligatorias(casillasDeOrden(ASE)), ['Informe Tipo A o Informe Tipo B', 'Orden de servicio'], 'asesoría: lo que nombra el correo');
igual(casillasACongelar(entrega(null, 'ASISTENCIA TECNICA EN SST')), ASE, 'una «asistencia técnica» de Colmena va como asesoría');
igual(etiquetasObligatorias(casillasDeOrden(casillasACongelar(entrega(null, 'PAUSAS')))), ['Orden de servicio'], 'sin tipo solo se exige la orden de servicio');
igual(casillasDeOrden(['acta', 'asistencia', 'evidencias', 'informe']).map((c) => c.clave), ['acta', 'asistencia', 'evidencias', 'informe'], 'una orden ya asignada conserva lo que se le pidió');
igual([casillasACongelar(entrega('A', '', 'Bolívar')), casillasACongelar(entrega('C', '', 'AXA Colpatria')), casillasACongelar(entrega('A', '', 'ARL SURA'))], [['acta'], ['asistencia', 'evidencias'], ['informe']], 'las demás ARL no cambian');

const d = await PDFDocument.create(); d.addPage(); const PDF = Buffer.from(await d.save());
const app = express(); app.use(express.json()); app.use(rutas); app.use(errorHandler);
const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
const token = 'zz-col-' + Date.now();
const url = 'http://127.0.0.1:' + srv.address().port + '/public/support/' + token;
let orden;
const enviar = async (soportes, claves, devueltas = null) => {
  await pool.query("UPDATE sst.ordenes_servicio SET estado='PROGRAMADA', soportes_requeridos=$2, soportes_rechazados=$3 WHERE id=$1", [orden, soportes, devueltas]);
  await pool.query('UPDATE sst.enlaces_publicos SET entregado_en=NULL WHERE orden_id=$1', [orden]);
  const fd = new FormData();
  for (const c of claves) fd.append(c, new Blob([PDF], { type: 'application/pdf' }), 'x.pdf');
  const r = await fetch(url + '/files', { method: 'POST', body: fd });
  const j = await r.json();
  return [r.status, r.ok ? j.data.map((x) => x.nombre_archivo).join() : String(j.error).split('.')[0]];
};
try {
  const arl = (await pool.query("SELECT id FROM sst.arls WHERE nombre ILIKE 'colm%' LIMIT 1")).rows[0].id;
  orden = (await pool.query("INSERT INTO sst.ordenes_servicio (codigo, arl_id, empresa_nombre, estado, horas_asignadas) VALUES ('ZZ-COLMENA-1',$1,'ZZ COLMENA','PROGRAMADA',1) RETURNING id", [arl])).rows[0].id;
  await pool.query('INSERT INTO sst.enlaces_publicos (orden_id, token) VALUES ($1,$2)', [orden, token]);
  igual(await enviar(ASE, ['informe_a', 'orden_servicio']), [201, 'informe-a.pdf,orden-servicio.pdf'], 'asesoría: basta el Tipo A');
  igual(await enviar(ASE, ['informe_b', 'orden_servicio', 'seguridad_social']), [201, 'informe-b.pdf,orden-servicio.pdf,seguridad-social.pdf'], 'o el Tipo B, con seguridad social');
  igual((await enviar(ASE, ['informe_a', 'informe_b', 'orden_servicio']))[0], 201, 'o los dos');
  igual(await enviar(ASE, ['orden_servicio']), [400, 'Falta adjuntar: Informe Tipo A o Informe Tipo B'], 'sin ningún informe no');
  igual(await enviar(ASE, ['informe_a']), [400, 'Falta adjuntar: Orden de servicio'], 'sin la orden tampoco');
  igual((await enviar(ASE, ['informe_a', 'orden_servicio', 'registro_asistencia']))[0], 400, 'y no admite registro de asistencia');
  igual((await enviar(CAP, ['registro_asistencia', 'orden_servicio', 'evaluacion']))[0], 201, 'capacitación: sin fotos ni seguridad social');
  igual(await enviar(CAP, ['registro_asistencia', 'orden_servicio']), [400, 'Falta adjuntar: Evaluación de proveedor'], 'capacitación: la evaluación es obligatoria');
  igual(await enviar(ASE, ['informe_a'], ['informe_a', 'informe_b']), [400, 'Falta adjuntar: Informe Tipo B'], 'en una corrección se exige todo lo devuelto');
} finally {
  if (orden) {
    for (const f of (await pool.query('SELECT url_archivo FROM sst.archivos_soporte WHERE orden_id=$1', [orden])).rows) await storage.remove(f.url_archivo).catch(() => {});
    await pool.query("DELETE FROM sst.notificaciones WHERE datos->>'orden_id' = $1", [orden]);
    await pool.query('DELETE FROM sst.ordenes_servicio WHERE id=$1', [orden]);
  }
  srv.close(); await pool.end();
}
console.log(fallos ? fallos + ' FALLOS' : 'TODO OK');
process.exit(fallos ? 1 : 0);
