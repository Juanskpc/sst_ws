/**
 * Qué soportes se piden por visita (M6) y cómo se llaman por dentro.
 *
 * El profesional sube desde el móvil, así que los nombres que llegan son
 * 'IMG_20260815_142233(1).jpg', 'documento final FIRMADO (2).pdf' o
 * 'vacio001 - simbolos ¿?¡!.pdf' — casos todos reales del almacenamiento
 * actual. Con esos nombres el administrador no sabe qué está abriendo, y en la
 * clave del objeto acaban caracteres que ni S3 ni un sistema de archivos
 * quieren.
 *
 * Por eso el nombre lo pone el sistema, no el usuario: el archivo se guarda
 * como `acta.pdf`, `asistencia.pdf` o `evidencias.jpg` según la casilla en la
 * que se subió. El nombre que traía se conserva aparte (`nombre_original`)
 * porque es lo que permite responderle al profesional "el que subiste como
 * IMG_2233.jpg" cuando hay que pedirle que repita uno.
 */

/**
 * TODAS las casillas que el portal sabe pedir, en el orden en que se piden y se
 * revisan. El `orden` es el del acta primero: es el documento que decide si la
 * visita se da por buena, así que es el que el administrador quiere ver al abrir.
 *
 * ⚠️ **No son las que se le piden a una orden concreta.** Desde ago-2026 cada
 * orden pide solo las suyas, que salen de la misma regla que decide sus
 * formatos (`entrega-arl.service.js`): una asesoría de Bolívar no lleva registro
 * fotográfico, y una asistencia técnica sí lleva informe. Esta lista es el
 * catálogo; `casillasDeOrden()` es lo que hay que usar para una orden.
 */
export const CATEGORIAS_SOPORTE = [
  { clave: 'acta', etiqueta: 'Acta de visita firmada', orden: 1 },
  { clave: 'asistencia', etiqueta: 'Lista de asistencia', orden: 2 },
  { clave: 'evidencias', etiqueta: 'Registro fotográfico / evidencias', orden: 3 },
  { clave: 'informe', etiqueta: 'Informe técnico o de gestión', orden: 4 },
  // 23-dic-2026 · Asistencias técnicas de Bolívar: obligatorios si se investiga un accidente
  // grave o mortal, opcionales en las demás. Admite varios archivos y también ZIP (`upload.js`).
  { clave: 'anexos', etiqueta: 'Anexos', orden: 5 },
  // 23-dic-2026 · Colmena, con los nombres que pidió JD&D. El `orden` las deja tal como las
  // enumeró: informes, orden de servicio… en la asesoría; asistencia, orden… en la capacitación.
  // `grupo`: basta UNA de las casillas que lo comparten. El manual de Colmena (ACC-A-047, 9.5)
  // usa el informe tipo A «donde no se requiera» el tipo B, así que casi siempre va uno solo.
  { clave: 'registro_asistencia', etiqueta: 'Registro de asistencia', orden: 1.1 },
  { clave: 'informe_a', etiqueta: 'Informe Tipo A', orden: 1.2, grupo: 'informe' },
  { clave: 'informe_b', etiqueta: 'Informe Tipo B', orden: 1.3, grupo: 'informe' },
  { clave: 'orden_servicio', etiqueta: 'Orden de servicio', orden: 1.4 },
  { clave: 'evaluacion', etiqueta: 'Evaluación de proveedor', orden: 1.5 },
  { clave: 'seguridad_social', etiqueta: 'Seguridad social', orden: 6 },
];

/**
 * Cajón de sastre. Existe para los archivos que llegan por el campo `files`
 * antiguo —una pestaña del portal abierta desde antes del cambio sigue
 * enviándolos así— y para los soportes que ya estaban guardados sin categoría.
 */
export const CATEGORIA_OTROS = { clave: 'otros', etiqueta: 'Otros soportes', orden: 9 };

/**
 * 22-dic-2026 · Documentos que adjunta la OFICINA, no el profesional: la aprobación
 * del caso que manda AXA por correo y lo demás que piden para radicar la factura.
 * No es una casilla: se SUMAN (no se reemplazan), nunca se le piden ni se le muestran
 * al profesional, y no se pueden devolver en un rechazo.
 */
export const CATEGORIA_OFICINA = { clave: 'oficina', etiqueta: 'Documento de la oficina', orden: 10 };

const PORCLAVE = new Map(
  [...CATEGORIAS_SOPORTE, CATEGORIA_OTROS, CATEGORIA_OFICINA].map((c) => [c.clave, c]),
);

/**
 * Las casillas que hay que pedirle al profesional de ESTA orden, ya expandidas
 * a `{clave, etiqueta}` y en el orden de revisión.
 *
 * `requeridas` es lo que quedó congelado en `ordenes_servicio.soportes_requeridos`
 * al asignar. Se congela y no se recalcula al vuelo a propósito: cambiar una
 * regla mañana no puede alterar lo que ya se le pidió a alguien por un enlace
 * que ya tiene en el correo.
 *
 * Sin lista —órdenes anteriores al cambio— se piden las tres de siempre, que es
 * exactamente lo que se les pidió cuando se asignaron.
 */
export function casillasDeOrden(requeridas) {
  const pedidas = new Map(
    (Array.isArray(requeridas) && requeridas.length ? requeridas : CASILLAS_HISTORICAS)
      .map((c) => String(c).trim().toLowerCase().split(':'))
      .filter(([clave]) => PORCLAVE.has(clave)),
  );
  return [...pedidas]
    .map(([clave, marca]) => ({ ...PORCLAVE.get(clave), opcional: esOpcional(clave) || marca === MARCA_OPCIONAL }))
    .sort((a, b) => a.orden - b.orden)
    .map((c) => ({
      clave: c.clave, etiqueta: c.etiqueta, opcional: c.opcional,
      ...(c.grupo && !c.opcional ? { grupo: c.grupo } : {}),
    }));
}

/**
 * Las casillas obligatorias, por su nombre y con las de un mismo `grupo` en una sola
 * entrada («Informe Tipo A o Informe Tipo B»). Con `subidas`, solo lo que falta.
 */
export function etiquetasObligatorias(casillas, subidas = []) {
  const grupos = new Map();
  for (const c of casillas.filter((x) => !x.opcional)) {
    const g = c.grupo ?? c.clave;
    grupos.set(g, [...(grupos.get(g) ?? []), c]);
  }
  return [...grupos.values()]
    .filter((g) => !g.some((c) => subidas.includes(c.clave)))
    .map((g) => g.map((c) => c.etiqueta).join(' o '));
}

/** ['A', 'B', 'C'] → 'A, B y C'. */
export function enumerar(nombres) {
  if (nombres.length <= 1) return nombres[0] || '';
  return `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
}

/**
 * 23-dic-2026 · Los anexos son obligatorios en unas órdenes y opcionales en otras, así
 * que no basta con mirar la casilla: se congela con la orden, como `anexos:opcional`.
 */
const MARCA_OPCIONAL = 'opcional';

/** Lo que se guarda en `soportes_requeridos` a partir de la entrega de la orden. */
export function casillasACongelar({ soportes, opcionales = [] }) {
  return soportes.map((c) => (opcionales.includes(c) && !esOpcional(c) ? `${c}:${MARCA_OPCIONAL}` : c));
}

/**
 * Casillas que se OFRECEN pero no se exigen en la entrega inicial (30-sep-2026,
 * pedido de JD&D): el registro fotográfico. Muchas empresas no dejan tomar fotos
 * dentro de sus instalaciones y la visita no puede quedarse sin entregar por eso;
 * el acta y la asistencia sí son las que decide la ARL.
 *
 * Es opcional solo en la ENTREGA: si el administrador la devuelve expresamente en
 * un rechazo, entonces sí hay que subirla (pedirla y no exigirla dejaría el
 * rechazo cerrado sin el documento que motivó el rechazo).
 */
const CASILLAS_OPCIONALES = new Set(['evidencias']);

export function esOpcional(clave) {
  return CASILLAS_OPCIONALES.has(String(clave || '').trim().toLowerCase());
}

/**
 * Lo que se pedía antes de que las casillas dependieran de la ARL. Es el
 * respaldo de las órdenes ya asignadas: sus enlaces siguen vivos y el
 * profesional tiene que poder entregar lo mismo que se le pidió.
 */
const CASILLAS_HISTORICAS = ['acta', 'asistencia', 'evidencias'];

/** Clave válida o 'otros'. Nunca lanza: un soporte siempre se puede guardar. */
export function normalizarCategoria(clave) {
  const c = String(clave || '').trim().toLowerCase();
  return PORCLAVE.has(c) ? c : CATEGORIA_OTROS.clave;
}

/**
 * ¿Es una casilla real del portal? A diferencia de `normalizarCategoria`, esto
 * SÍ distingue: se usa para validar lo que llega en un rechazo, donde meter en
 * 'otros' una categoría escrita mal significaría desbloquear la casilla
 * equivocada al profesional.
 */
export function esCategoriaValida(clave) {
  return PORCLAVE.has(String(clave || '').trim().toLowerCase());
}

/** 'acta, evidencias' → 'Acta de visita firmada y Registro fotográfico…'. */
export function listaEtiquetas(claves) {
  return enumerar((claves || []).map((c) => etiquetaCategoria(c)));
}

export function etiquetaCategoria(clave) {
  return (PORCLAVE.get(normalizarCategoria(clave)) || CATEGORIA_OTROS).etiqueta;
}

/** Extensión que corresponde al contenido REAL, no a la que traía el nombre. */
const EXTENSIONES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/zip': 'zip',
};

/**
 * Nombre interno del archivo: `acta.pdf`, `evidencias-2.jpg`.
 *
 * La extensión sale del mime FINAL, después de comprimir: un PNG que se
 * reescribe como JPEG tiene que dejar de llamarse `.png` o el visor —que elige
 * `<iframe>` o `<img>` por el tipo— y cualquier descarga posterior mentirían
 * sobre el contenido.
 *
 * @param indice  Posición dentro de su categoría (0 = el primero, sin sufijo).
 */
export function nombreCanonico(categoria, mime, indice = 0) {
  const clave = normalizarCategoria(categoria);
  const ext = EXTENSIONES[String(mime || '').toLowerCase()] || 'bin';
  const sufijo = indice > 0 ? `-${indice + 1}` : '';
  return `${clave.replaceAll('_', '-')}${sufijo}.${ext}`;
}

/** Orden de revisión: primero el acta, luego asistencia, luego evidencias. */
export function ordenCategoria(clave) {
  return (PORCLAVE.get(normalizarCategoria(clave)) || CATEGORIA_OTROS).orden;
}

/**
 * Nombre original tal como lo escribió la persona, no como lo decodifica multer.
 *
 * busboy interpreta el `filename` de un multipart como **latin1**, así que
 * 'simbolos ¿?¡!.pdf' se guardaba como 'simbolos Â¿?Â¡!.pdf' y cualquier tilde
 * de un nombre en español quedaba rota. El archivo se sirve con su nombre
 * canónico, pero este campo es el que permite decirle al profesional CUÁL de
 * los suyos tiene que repetir, y para eso tiene que ser legible.
 */
export function nombreOriginalLegible(nombre) {
  const bruto = String(nombre || '');
  if (!bruto) return null;
  try {
    const reinterpretado = Buffer.from(bruto, 'latin1').toString('utf8');
    // Si la reinterpretación produce el carácter de reemplazo, el nombre ya
    // venía bien en UTF-8 y tocarlo lo estropearía.
    return reinterpretado.includes('�') ? bruto : reinterpretado;
  } catch {
    return bruto;
  }
}
