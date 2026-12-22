// 21-dic-2026 · El radicado aplica a TODAS las ARL y se rechaza en órdenes particulares.
// Los servicios abren su propia transacción, así que crea órdenes desechables y las BORRA al final.
//   node --import tsx scripts/verificar-radicados-arl.mjs      (contra jdd_dev, con el túnel abierto)
import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { crearRadicado, actualizarRadicado, eliminarRadicado } from '../src/modules/orders/radicados.service.js';

if (!/jdd_dev/.test(process.env.DATABASE_URL ?? '')) throw new Error('Solo contra jdd_dev.');
let fallos = 0;
const ok = (c, t) => { if (!c) fallos++; console.log((c ? 'OK   ' : 'FAIL ') + t); };
const marca = 'ZZ-RADICADO-' + Date.now();
const ids = [];
// chk_ordenes_un_pagador: o ARL o tercero pagador, exactamente uno.
const nueva = async (arlId, i, pagador = null) => {
  const r = await pool.query(
    `INSERT INTO sst.ordenes_servicio (codigo, arl_id, empresa_nombre, pagador_tercero_id) VALUES ($1, $2, 'ZZ RADICADO', $3) RETURNING id`,
    [marca + '-' + i, arlId, pagador]);
  ids.push(r.rows[0].id);
  return r.rows[0].id;
};
try {
  const arls = (await pool.query('SELECT id, nombre FROM sst.arls ORDER BY nombre')).rows;
  for (const [i, a] of arls.entries()) {
    const id = await nueva(a.id, i);
    await crearRadicado(id, { numero: 'R-1', fecha: '2026-12-18', aprobado: false });
    const l = await crearRadicado(id, { numero: 'R-2', fecha: '2026-12-21' });
    await actualizarRadicado(id, l[0].id, { aprobado: true });
    const o = (await pool.query('SELECT numero_radicado, radicado_aprobado FROM sst.ordenes_servicio WHERE id=$1', [id])).rows[0];
    ok(o.numero_radicado === 'R-2' && o.radicado_aprobado === true && l.length === 2, a.nombre + ': registra, corrige y conserva historial');
    const q = await eliminarRadicado(id, l[0].id);
    ok(q.length === 1 && q[0].numero === 'R-1' && q[0].vigente, a.nombre + ': al eliminar el vigente vuelve el anterior');
  }
  const part = await nueva(null, 'P', (await pool.query('SELECT id FROM sst.terceros LIMIT 1')).rows[0].id);
  const e = await crearRadicado(part, { numero: 'X' }).then(() => null, (x) => x);
  ok(/particulares/.test(e?.message ?? ''), 'orden particular: rechazado');
} finally {
  if (ids.length) await pool.query('DELETE FROM sst.ordenes_servicio WHERE id = ANY($1::uuid[])', [ids]);
  const quedan = (await pool.query("SELECT count(*)::int n FROM sst.ordenes_servicio WHERE codigo LIKE $1", [marca + '%'])).rows[0].n;
  ok(quedan === 0, 'no quedaron órdenes de prueba');
  await pool.end();
}
process.exit(fallos ? 1 : 0);
