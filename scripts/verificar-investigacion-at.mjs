// 23-dic-2026 · Investigación de accidente grave o mortal (Bolívar): plantilla propia y anexos.
// Reglas y archivos en memoria; la subida, por el portal real con una orden DESECHABLE. Solo jdd_dev.
//   node --import tsx scripts/verificar-investigacion-at.mjs
import 'dotenv/config';
import fs from 'node:fs/promises';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
if (!/jdd_dev/.test(process.env.DATABASE_URL ?? '')) throw new Error('Solo contra jdd_dev.');
process.env.EMAIL_DRIVER = 'console';
const { pool } = await import('../src/config/db.js');
const { storage } = await import('../src/services/storage.service.js');
const { errorHandler } = await import('../src/middleware/error.js');
const { default: rutas } = await import('../src/routes/index.js');
const { entregaDeLaOrden } = await import('../src/services/entrega-arl.service.js');
const { casillasACongelar } = await import('../src/services/soportes.service.js');
const { generarPaquete } = await import('../src/modules/facturacion/paquete.service.js');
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
const normal = formatos('ASISTENCIA TECNICA EN SST');
ok(normal.formatos.join() === 'at031,informeBolivar' && normal.opcionales.join() === 'anexos', 'la asistencia técnica normal ofrece los anexos como opcionales', normal);
ok(casillasACongelar(normal).join() === 'acta,informe,anexos:opcional', 'y así queda congelada', casillasACongelar(normal));
ok(casillasACongelar(formatos('INVESTIGACION DE ACCIDENTE GRAVE')).join() === 'acta,informe,anexos', 'en la investigación siguen obligatorios');
ok(casillasACongelar(formatos('CAP', 'C')).join() === 'acta,asistencia,evidencias', 'la capacitación no cambia');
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
const zipBueno = async (mb = 0) => { const z = new JSZip(); z.file('foto.bin', Buffer.alloc(Math.max(10, mb * 1048576), 7)); return z.generateAsync({ type: 'nodebuffer', compression: 'STORE' }); };
const reabrir = async (soportes) => {
  await pool.query("UPDATE sst.ordenes_servicio SET estado='PROGRAMADA', soportes_requeridos=$2 WHERE id=$1", [orden, soportes]);
  await pool.query('UPDATE sst.enlaces_publicos SET entregado_en=NULL WHERE orden_id=$1', [orden]);
};
const enviar = async (campos) => {
  const fd = new FormData();
  for (const [c, n, b, m] of campos) fd.append(c, new Blob([b ?? await pdf()], { type: m ?? 'application/pdf' }), n);
  const r = await fetch(url + '/files', { method: 'POST', body: fd });
  return { s: r.status, ...(await r.json()) };
};
let orden, factura;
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

  // ZIP
  await reabrir('{acta,informe,anexos}');
  const base = [['acta', 'a.pdf'], ['informe', 'i.pdf']];
  const z = await enviar([...base, ['anexos', 'pruebas.zip', await zipBueno(10), 'application/x-zip-compressed'], ['anexos', 'otro.pdf']]);
  ok(z.s === 201 && z.data.some((d) => d.mime === 'application/zip' && d.nombre_archivo === 'anexos.zip'), 'un ZIP de 10 MB y un PDF como anexos', z);
  const bajado = await fetch(url + '/files/' + z.data?.find((d) => d.mime === 'application/zip')?.id);
  ok(/^attachment/.test(bajado.headers.get('content-disposition')) && (await bajado.arrayBuffer()).byteLength > 10 * 1048576, 'el asesor lo puede volver a descargar');
  await reabrir('{acta,informe,anexos}');
  for (const [campos, texto] of [
    [[['acta', 'a.zip', await zipBueno(), 'application/zip'], ['informe', 'i.pdf'], ['anexos', 'x.pdf']], 'un ZIP en la casilla del acta se rechaza'],
    [[...base, ['anexos', 'falso.zip', Buffer.from('no soy un zip'), 'application/zip']], 'un ZIP falso se rechaza'],
    [[...base, ['anexos', 'x.rar', Buffer.from('Rar!'), 'application/vnd.rar']], 'un RAR se rechaza'],
    [[...base, ['anexos', 'grande.pdf', Buffer.alloc(5 * 1048576)]], 'un PDF de 5 MB se sigue rechazando'],
    [[...base, ['anexos', 'enorme.zip', await zipBueno(21), 'application/zip']], 'un ZIP de 21 MB se rechaza'],
  ]) { const r = await enviar(campos); ok([400, 413].includes(r.s), texto + ' («' + r.error + '»)', r.s); }

  // Paquete de Bolívar: el ZIP va aparte.
  const tercero = (await pool.query("SELECT tercero_id FROM sst.arls WHERE id=$1", [arl])).rows[0].tercero_id;
  if (tercero) {
    await reabrir('{acta,informe,anexos}');
    await enviar([...base, ['anexos', 'pruebas.zip', await zipBueno(), 'application/zip']]);
    factura = (await pool.query("INSERT INTO sst.documentos_electronicos (tipo, estado, prefijo, numero, tercero_id, reference_code) VALUES ('FACTURA','VALIDADO','ZZ',999002,$1,'ZZ-INVEST') RETURNING id", [tercero])).rows[0].id;
    await pool.query('INSERT INTO sst.documento_ordenes (documento_id, orden_id) VALUES ($1,$2)', [factura, orden]);
    const p = await generarPaquete(factura);
    const nombres = Object.keys((await JSZip.loadAsync(p.buffer)).files);
    ok(nombres.some((n) => /2\.1\.ANEXOS-ZZ INVESTIGACION SEC 1\.zip$/.test(n)) && nombres.some((n) => /2\.1\.AT031.*\.pdf$/.test(n)), 'el paquete lleva el PDF de la orden y su ZIP de anexos', nombres);
    ok(!p.avisos.some((a) => /no se incluyó/.test(a)), 'sin aviso de archivo excluido', p.avisos);
  } else console.log('--   paquete sin probar: Bolívar no tiene tercero en jdd_dev');

  // Asistencia técnica normal: opcionales.
  await reabrir('{acta,informe,anexos:opcional}');
  const cas = (await (await fetch(url)).json()).data.casillas;
  ok(cas.length === 3 && cas[2].opcional === true && !cas[1].opcional, 'asistencia normal: anexos opcionales en el portal', cas);
  ok((await enviar(base)).s === 201, 'y se puede enviar sin ellos');
} finally {
  if (factura) {
    await pool.query('DELETE FROM sst.documento_ordenes WHERE documento_id=$1', [factura]);
    await pool.query('DELETE FROM sst.documentos_electronicos WHERE id=$1', [factura]);
  }
  if (orden) {
    for (const f of (await pool.query('SELECT url_archivo FROM sst.archivos_soporte WHERE orden_id=$1', [orden])).rows) await storage.remove(f.url_archivo).catch(() => {});
    await pool.query("DELETE FROM sst.notificaciones WHERE datos->>'orden_id' = $1", [orden]);
    await pool.query('DELETE FROM sst.ordenes_servicio WHERE id=$1', [orden]);
  }
  srv.close(); await pool.end();
}
console.log(fallos ? fallos + ' FALLOS' : 'TODO OK');
process.exit(fallos ? 1 : 0);
