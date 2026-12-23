// 23-dic-2026 · Investigación de accidente grave o mortal (Bolívar): plantilla propia y anexos.
// Reglas y archivos en memoria; la subida, por el portal real con una orden DESECHABLE. Solo jdd_dev.
//   node --import tsx scripts/verificar-investigacion-at.mjs
import 'dotenv/config';
import fs from 'node:fs/promises';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
if (!/jdd_dev/.test(process.env.DATABASE_URL ?? '')) throw new Error('Solo contra jdd_dev.');
process.env.EMAIL_DRIVER = 'console';
const { pool } = await import('../src/config/db.js');
const { storage } = await import('../src/services/storage.service.js');
const { errorHandler } = await import('../src/middleware/error.js');
const { default: rutas } = await import('../src/routes/index.js');
const { entregaDeLaOrden } = await import('../src/services/entrega-arl.service.js');
const { generarFormatosArl } = await import('../src/services/formatos-arl.service.js');

let fallos = 0;
const ok = (c, t, x) => { if (!c) fallos++; console.log((c ? 'OK   ' : 'FAIL ') + t + (c || x === undefined ? '' : ' → ' + JSON.stringify(x))); };
const formatos = (tipo_actividad, tipo_servicio_arl = 'T', arl_nombre = 'Bolívar') =>
  entregaDeLaOrden({ arl_nombre, tipo_actividad, tipo_servicio_arl, modalidad_ejecucion: 'PRESENCIAL', horas_asignadas: 1 });
const INV = 'at031,informeInvestigacionBolivar';

for (const t of ['INVESTIGACION DE ACCCIDENTE MORTAL', 'INVESTIGACION DE ACCIDENTE MORTAL', 'INVESTIGACION DE ACCIDENTE GRAVE', 'Investigación de accidente grave']) {
  const e = formatos(t);
  ok(e.formatos.join() === INV && e.soportes.join() === 'acta,informe,anexos', t, e);
}
ok(formatos('INVESTIGACION DE ACCIDENTE GRAVE', null).formatos.join() === INV, 'sin letra de tipo también se reconoce');
ok(formatos('INVESTIGACION DE INCIDENTES Y ACCIDENTES DE TRABAJ', 'C').formatos.join() === 'at031,at028', 'la capacitación en investigación sigue igual');
ok(formatos('ASISTENCIA TECNICA EN SST').formatos.join() === 'at031,informeBolivar', 'la asistencia técnica normal sigue igual');
ok(formatos('INVESTIGACION DE ACCIDENTE GRAVE', 'A', 'AXA Colpatria').soportes.includes('anexos') === false, 'las demás ARL no cambian');

const docs = await generarFormatosArl({
  orden: { codigo: 'ZZ', arl_nombre: 'Bolívar', tipo_servicio_arl: 'T', tipo_actividad: 'INVESTIGACION DE ACCCIDENTE MORTAL', modalidad_ejecucion: 'PRESENCIAL', empresa_nombre: 'ZZ', horas_asignadas: 1 },
  profesional: { nombre: 'ZZ' }, franjas: [],
});
const plantilla = await fs.readFile(new URL('../assets/formatos-arl/bolivar/informe-investigacion-at.docx', import.meta.url));
const word = docs.find((d) => d.filename.endsWith('.docx'));
ok(docs.length === 2 && word?.buffer.equals(plantilla), 'salen el AT-031 y la plantilla de investigación, intacta', docs.map((d) => d.filename));

const pdf = async () => { const d = await PDFDocument.create(); d.addPage(); return Buffer.from(await d.save()); };
const app = express(); app.use(express.json()); app.use(rutas); app.use(errorHandler);
const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
const token = 'zz-inv-' + Date.now();
const url = 'http://127.0.0.1:' + srv.address().port + '/public/support/' + token;
const enviar = async (campos) => {
  const fd = new FormData();
  for (const [c, n] of campos) fd.append(c, new Blob([await pdf()], { type: 'application/pdf' }), n);
  const r = await fetch(url + '/files', { method: 'POST', body: fd });
  return { s: r.status, ...(await r.json()) };
};
let orden;
try {
  const arl = (await pool.query("SELECT id FROM sst.arls WHERE nombre ILIKE 'bol%' LIMIT 1")).rows[0].id;
  orden = (await pool.query(
    "INSERT INTO sst.ordenes_servicio (codigo, arl_id, codigo_cronograma, secuencia, empresa_nombre, estado, horas_asignadas, soportes_requeridos) VALUES ('ZZ-INVEST-1',$1,'ZZ999','1','ZZ INVESTIGACION','PROGRAMADA',1,'{acta,informe,anexos}') RETURNING id", [arl])).rows[0].id;
  await pool.query('INSERT INTO sst.enlaces_publicos (orden_id, token) VALUES ($1,$2)', [orden, token]);
  const casillas = (await (await fetch(url)).json()).data.casillas;
  ok(casillas.map((c) => c.clave).join() === 'acta,informe,anexos' && !casillas[2].opcional, 'el portal pide los anexos y son obligatorios', casillas);
  const sin = await enviar([['acta', 'a.pdf'], ['informe', 'i.pdf']]);
  ok(sin.s === 400 && /Anexos/.test(sin.error), 'sin anexos no deja enviar', sin);
  const ocho = Array.from({ length: 8 }, (_, i) => ['anexos', 'anexo ' + (i + 1) + '.pdf']);
  const con = await enviar([['acta', 'a.pdf'], ['informe', 'i.pdf'], ...ocho]);
  ok(con.s === 201 && con.data.length === 10 && con.data.at(-1).nombre_archivo === 'anexos-8.pdf', 'acta, informe y 8 anexos en un envío', con);
  ok((await pool.query('SELECT estado::text e FROM sst.ordenes_servicio WHERE id=$1', [orden])).rows[0].e === 'EJECUTADA', 'la orden queda EJECUTADA');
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
