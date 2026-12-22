// 22-dic-2026 · «Otros documentos» que adjunta la oficina y su sitio en el paquete de AXA.
// Levanta la API en un puerto propio, usa una orden y una factura DESECHABLES y las borra. Solo jdd_dev.
//   node --import tsx scripts/verificar-documentos-oficina.mjs
import 'dotenv/config';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
if (!/jdd_dev/.test(process.env.DATABASE_URL ?? '')) throw new Error('Solo contra jdd_dev.');
const { pool } = await import('../src/config/db.js');
const { signToken } = await import('../src/utils/security.js');
const { storage } = await import('../src/services/storage.service.js');
const { errorHandler } = await import('../src/middleware/error.js');
const { default: rutas } = await import('../src/routes/index.js');
const { infoPaquete, generarPaquete } = await import('../src/modules/facturacion/paquete.service.js');

let fallos = 0;
const ok = (c, t, x) => { if (!c) fallos++; console.log((c ? 'OK   ' : 'FAIL ') + t + (c || x === undefined ? '' : ' → ' + JSON.stringify(x))); };
// Cada PDF con un ancho de página distinto: así se comprueba el ORDEN dentro del paquete.
const pdf = async (ancho) => { const d = await PDFDocument.create(); d.addPage([ancho, 500]); return Buffer.from(await d.save()); };
const app = express(); app.use(express.json()); app.use(rutas); app.use(errorHandler);
const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
const url = 'http://127.0.0.1:' + srv.address().port;
const u = (await pool.query("SELECT id, correo, rol::text, nombre FROM sst.usuarios WHERE rol='admin' LIMIT 1")).rows[0];
const tk = (rol) => ({ Authorization: 'Bearer ' + signToken({ id: u.id, correo: u.correo, rol, nombre: u.nombre }) });
const subir = async (id, archivos, rol = 'contador') => {
  const fd = new FormData();
  for (const [n, b, m] of archivos) fd.append('documentos', new Blob([b], { type: m }), n);
  const r = await fetch(url + '/orders/' + id + '/documentos-oficina', { method: 'POST', headers: tk(rol), body: fd });
  return { s: r.status, ...(await r.json()) };
};
const claves = [];
let orden, factura, lote;
try {
  const arl = (await pool.query("SELECT id, tercero_id FROM sst.arls WHERE nombre ILIKE '%axa%' AND tercero_id IS NOT NULL")).rows[0];
  const original = await storage.put('supports/zz-prueba', 'orden.pdf', await pdf(301)); claves.push(original);
  // Como lo deja la importación de verdad: el PDF en el LOTE, no en la orden.
  lote = (await pool.query("INSERT INTO sst.lotes_importacion (nombre_archivo, url_archivo, tipo_mime, estado, total_ordenes) VALUES ('ZZ orden.pdf',$1,'application/pdf','PROCESADO',1) RETURNING id", [original])).rows[0].id;
  orden = (await pool.query(
    "INSERT INTO sst.ordenes_servicio (codigo, arl_id, numero_orden, empresa_nombre, estado, horas_asignadas, lote_importacion_id) VALUES ('ZZ-OFICINA-1',$1,'ZZ9990001','ZZ OFICINA','FINALIZADA',2,$2) RETURNING id", [arl.id, lote])).rows[0].id;
  const asis = await storage.put('supports/zz-prueba', 'asistencia.pdf', await pdf(302)); claves.push(asis);
  await pool.query("INSERT INTO sst.archivos_soporte (orden_id,url_archivo,nombre_archivo,categoria,mime) VALUES ($1,$2,'asistencia.pdf','asistencia','application/pdf')", [orden, asis]);
  const token = 'zz-oficina-' + Date.now();
  await pool.query('INSERT INTO sst.enlaces_publicos (orden_id, token) VALUES ($1,$2)', [orden, token]);
  factura = (await pool.query(
    "INSERT INTO sst.documentos_electronicos (tipo, estado, prefijo, numero, tercero_id, reference_code) VALUES ('FACTURA','VALIDADO','ZZ',999001,$1,'ZZ-OFICINA') RETURNING id", [arl.tercero_id])).rows[0].id;
  await pool.query('INSERT INTO sst.documento_ordenes (documento_id, orden_id) VALUES ($1,$2)', [factura, orden]);

  const sin = await generarPaquete(factura);
  ok(sin.avisos.some((a) => /aprobación de AXA/.test(a)), 'sin la aprobación, el paquete sale y lo avisa', sin.avisos);
  const a = await subir(orden, [['Caso aprobado ñandú.pdf', await pdf(303), 'application/pdf'], ['otro.pdf', await pdf(304), 'application/pdf']]);
  ok(a.s === 201 && a.data.length === 2 && a.data[0].nombre_original === 'Caso aprobado ñandú.pdf', 'la contadora agrega dos a la vez y se conserva el nombre', a);
  const b = await subir(orden, [['mas.pdf', await pdf(305), 'application/pdf']], 'administrativo');
  ok(b.s === 201 && b.data[0].nombre_archivo === 'oficina-3.pdf', 'otro se SUMA, no reemplaza', b);
  ok((await subir(orden, [['x.pdf', await pdf(1), 'application/pdf']], 'auditor')).s === 403, 'el auditor no puede');
  ok((await subir(orden, [['x.docx', Buffer.from('x'), 'application/msword']])).s === 400, 'Word se rechaza con mensaje');

  const lista = (await (await fetch(url + '/orders/' + orden + '/supports', { headers: tk('admin') })).json()).data;
  ok(lista.map((s) => s.categoria).join() === 'asistencia,oficina,oficina,oficina', 'en el visor salen después de los soportes', lista.map((s) => s.categoria));
  const portal = (await (await fetch(url + '/public/support/' + token)).json()).data;
  ok(portal?.soportes_cargados?.length === 1, 'el asesor NO los ve en su enlace', portal?.soportes_cargados);
  const ajeno = await fetch(url + '/public/support/' + token + '/files/' + a.data[0].id);
  ok(ajeno.status === 404, 'ni los abre adivinando el id', ajeno.status);

  const info = await infoPaquete(factura);
  ok(info.ordenes[0].soportes === 1 && info.ordenes[0].adicionales === 3 && info.ordenes[0].tiene_original, 'el paquete los cuenta aparte', info.ordenes);
  const paq = await generarPaquete(factura);
  const anchos = (await PDFDocument.load(paq.buffer)).getPages().map((pg) => pg.getWidth());
  ok(anchos.join() === '301,302,303,304,305' && !paq.avisos.length, 'PDF de AXA: orden original, soporte, otros documentos', [anchos, paq.avisos]);

  const del = (id) => fetch(url + '/orders/' + orden + '/documentos-oficina/' + id, { method: 'DELETE', headers: tk('admin') }).then((r) => r.status);
  ok((await del(lista[0].id)) === 400, 'un soporte del asesor no se borra por aquí');
  ok((await del(b.data[0].id)) === 200 && (await storage.get(b.data[0].url_archivo).then(() => false, () => true)), 'quitar uno borra también el archivo');
} finally {
  if (orden) claves.push(...(await pool.query('SELECT url_archivo FROM sst.archivos_soporte WHERE orden_id=$1', [orden])).rows.map((r) => r.url_archivo));
  if (factura) { await pool.query('DELETE FROM sst.documento_ordenes WHERE documento_id=$1', [factura]); await pool.query('DELETE FROM sst.documentos_electronicos WHERE id=$1', [factura]); }
  if (orden) await pool.query('DELETE FROM sst.ordenes_servicio WHERE id=$1', [orden]);
  if (lote) await pool.query('DELETE FROM sst.lotes_importacion WHERE id=$1', [lote]);
  for (const k of new Set(claves)) await storage.remove(k).catch(() => {});
  srv.close(); await pool.end();
}
console.log(fallos ? fallos + ' FALLOS' : 'TODO OK');
process.exit(fallos ? 1 : 0);
