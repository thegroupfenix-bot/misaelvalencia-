const express = require("express");
const db = require("../db/database");
const { camposNumericos, cifrasDelCuerpo } = require("./_helpers");
// Estos tres estaban requeridos a mitad del archivo, debajo de código que los
// usa. Funcionaba mientras el uso estuviera dentro de una función, y reventó
// en cuanto una guarda nueva se usó como argumento de `router.get`, que se
// evalúa al cargar. Los imports van arriba: es la única posición en la que no
// hay que razonar sobre el orden.
const { authenticate } = require("../middleware/auth");
const { ADMINS } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");

// GOS-25 · Los dos precios del catálogo, validados antes de guardarse en los
// DOS caminos: crear y actualizar. Son los que alimentan toda cotización que
// arranque del centro de precios.
//
// Se declara aquí arriba y no junto al primer handler que la usa: en la
// versión anterior quedaba declarada DESPUÉS de uno de sus dos usos y
// funcionaba solo porque ese uso está dentro de una función que corre más
// tarde. Ese tipo de dependencia de orden ya rompió tres cosas en este
// sistema, siempre en una instalación nueva y nunca en la de desarrollo.
const PRECIOS_PRODUCTO = ["fob_price", "cif_price"];

// Declarada ACÁ ARRIBA y no junto a las demás guardas, porque esta se usa como
// argumento de `router.get` y eso se evalúa al cargar el módulo: declararla
// después de la ruta la deja en `undefined` y express revienta al arrancar.
//
// Es la tercera vez que una dependencia de orden muerde en este archivo. Las
// otras dos funcionaban por casualidad —el uso estaba dentro de una función
// que corre más tarde— y esta no, así que al menos falló de frente.
const verHistorialPrecios = requirePermOrLevel("price-center", "VER", 40);

// ─── GOS-28 · Quién ve precios, y de qué productos ──────────────────────────
//
// LA PREGUNTA Y LA RESPUESTA
//
// `GET /price-center/products` solo exigía estar autenticado, y la consulta es
// `SELECT *` sobre una tabla que tiene `fob_price` y `cif_price`. Los roles
// CLIENT y SUPPLIER son nivel 20 y pasaban.
//
// Le pregunté al dueño si el proveedor debe ver esos precios. Respondió que
// no, y que el cliente solo lo que se le cotiza.
//
// POR QUÉ IMPORTABA MÁS DE LO QUE PARECÍA
//
// Que un CLIENTE vea la lista de precios es lo que se quiere: para eso existe
// una lista de precios. Que un PROVEEDOR vea el FOB y el CIF de lo que él
// mismo nos vende es otra cosa: con el precio al que le compramos —que él
// conoce— tiene nuestro margen exacto. Es información de negociación entrando
// en manos de la contraparte, por una pantalla de consulta que nadie pensó
// como pública.
//
// CÓMO SE HACE
//
// Al proveedor se le quitan los precios del resultado, no el catálogo: puede
// seguir viendo qué productos se manejan, sus especificaciones y sus puertos
// —que es lo que necesita para ofrecer— sin ver a cuánto se revenden.
//
// Al cliente se le acotan los PRODUCTOS a los que aparecen en cotizaciones
// suyas. El vínculo sale de `users.linked_client_id`, que `authenticate` relee
// de la base en cada petición y no del token: un vínculo retirado surte
// efecto de inmediato.
//
// Nadie más se toca. Quien trabaja adentro sigue viendo todo.
const CAMPOS_DE_PRECIO = ["fob_price", "cif_price", "price_updated_at", "price_status"];

function sinPrecios(producto) {
  const limpio = { ...producto };
  for (const c of CAMPOS_DE_PRECIO) delete limpio[c];
  // Se dice que están ocultos en lugar de callarlo: si la pantalla no los
  // encuentra y no sabe por qué, va a mostrar "undefined" o un cero, y un
  // cero en un precio es peor que la ausencia.
  limpio.prices_hidden = true;
  limpio.prices_hidden_reason = "El rol no tiene visibilidad de precios de venta.";
  return limpio;
}

// Los códigos y los id de producto que este cliente tiene cotizados. Se
// consultan las dos columnas porque la cotización referencia al producto por
// id o por código, según cómo se haya creado.
function productosCotizadosA(clientId) {
  if (!clientId) return { ids: [], codes: [] };
  // ─── GOS-237 · ALCANCE GLOBAL A PROPOSITO: cotizaciones-del-propio-cliente ─
  //
  // Esto corre para el PORTAL DEL CLIENTE: decide qué productos ve un cliente,
  // y la regla es «los que le hemos cotizado». Las cotizaciones son de las
  // empresas del grupo, pero el cliente es del grupo: si GLV Colombia le cotizó
  // urea y la operación de Brasil le cotizó soya, las dos son SUS cotizaciones.
  //
  // Acotarlo por empresa sería el defecto al revés: **le esconderíamos al
  // cliente productos que efectivamente le cotizamos**, y no protege nada,
  // porque el cliente no ve la cotización ajena —ve el producto que a él le
  // ofrecieron—.
  const filas = db.prepare(
    `SELECT DISTINCT product_id, product_code FROM commercial_quotes WHERE client_id = ?`)
    .all(clientId);
  return {
    ids:   filas.map(f => f.product_id).filter(v => v != null),
    codes: filas.map(f => f.product_code).filter(v => v != null),
  };
}

// Aplica las dos reglas a una lista de productos ya leída.
function visiblesPara(user, productos) {
  const rol = user?.role;
  if (rol === "SUPPLIER") return productos.map(sinPrecios);
  if (rol === "CLIENT") {
    const { ids, codes } = productosCotizadosA(user?.linked_client_id);
    if (!ids.length && !codes.length) return [];
    const setIds = new Set(ids.map(Number));
    const setCodes = new Set(codes.map(String));
    return productos.filter(p => setIds.has(Number(p.id)) ||
      (p.commercial_name && setCodes.has(String(p.commercial_name))) ||
      setCodes.has(String(p.id)));
  }
  return productos;
}
const router = express.Router();
router.use(authenticate);

const parseArr = (v) => { try { return JSON.parse(v || "[]"); } catch { return []; } };
const parseObj = (v) => { try { return JSON.parse(v || "{}"); } catch { return {}; } };

function getPriceStatus(updatedAt) {
  if (!updatedAt) return "red";
  const diff = (Date.now() - new Date(updatedAt).getTime()) / (1000 * 60 * 60 * 24);
  if (diff < 1) return "green";
  if (diff <= 3) return "yellow";
  return "red";
}

function formatProduct(p) {
  return {
    ...p,
    origin_countries: parseArr(p.origin_countries),
    incoterms:        parseArr(p.incoterms),
    images:           parseArr(p.images),
    certifications:   parseArr(p.certifications),
    ports:            parseArr(p.ports),
    market_segments:  parseArr(p.market_segments),
    specs:            parseObj(p.specs),
    price_status:     getPriceStatus(p.price_updated_at),
  };
}

// GET /price-center/categories
router.get("/categories", (req, res) => {
  const cats = db.prepare("SELECT * FROM pc_categories WHERE active = 1 ORDER BY sort_order").all();
  res.json(cats);
});

// GET /price-center/breeds
router.get("/breeds", (req, res) => {
  const { species } = req.query;
  let sql = "SELECT * FROM pc_breeds WHERE active = 1";
  const params = [];
  if (species) { sql += " AND species = ?"; params.push(species.toUpperCase()); }
  sql += " ORDER BY species, name";
  res.json(db.prepare(sql).all(...params).map(b => ({ ...b, origin_countries: parseArr(b.origin_countries) })));
});

// GET /price-center/products
router.get("/products", (req, res) => {
  const { category, search, availability, archived = "0" } = req.query;
  const isArchived = archived === "1" ? 0 : 1; // active=1 means not archived
  let sql = "SELECT * FROM pc_products WHERE active = ?";
  const params = [isArchived];
  if (category)     { sql += " AND category_slug = ?"; params.push(category); }
  if (availability) { sql += " AND availability = ?";  params.push(availability); }
  if (search) {
    sql += " AND (name_es LIKE ? OR name_en LIKE ? OR commercial_name LIKE ?)";
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  sql += " ORDER BY category_slug, name_es";
  res.json(visiblesPara(req.user, db.prepare(sql).all(...params).map(formatProduct)));
});

// GET /price-center/products/:id
router.get("/products/:id", (req, res) => {
  const p = db.prepare("SELECT * FROM pc_products WHERE id = ?").get(req.params.id);
  if (!p) return res.status(404).json({ error: "Producto no encontrado" });
  // El acotamiento vale igual pedido de uno en uno: si solo se aplicara al
  // listado, bastaría recorrer los id a mano para ver todo el catálogo.
  const [visible] = visiblesPara(req.user, [formatProduct(p)]);
  if (!visible) return res.status(404).json({ error: "Producto no encontrado" });
  res.json(visible);
});

// GET /price-center/products/:id/price-history
// GOS-28 · El historial de precios es interno.
//
// Esto respondía a cualquiera autenticado, y devuelve `old_value` y
// `new_value`: no el precio, sino CÓMO SE MOVIÓ. Un cliente que ve que el
// precio bajó un 20 % el mes pasado tiene con qué pedir el mismo descuento, y
// un proveedor que ve que subió sabe cuánto puede subirnos a nosotros.
//
// Es información distinta de la lista de precios y merece una puerta distinta:
// la lista es para vender, el historial es para decidir cómo vender.
//
// El nivel 40 deja fuera a CLIENT y SUPPLIER, que son nivel 20, y deja dentro
// a todo el que trabaja adentro. Verificado antes de cerrarlo: la única
// pantalla que lo consume es PriceCenterView, que es interna.
router.get("/products/:id/price-history", verHistorialPrecios, (req, res) => {
  const rows = db.prepare(
    "SELECT * FROM pc_price_history WHERE product_id = ? ORDER BY ts DESC LIMIT 100"
  ).all(req.params.id);
  res.json(rows);
});

// ─── Admin-only CRUD ──────────────────────────────────────────────────────────
// GOS-24 · El eje aditivo, con la lista de administradores conservada como
// puerta heredada.
//
// Antes el centro de precios solo dejaba escribir a SUPER_ADMIN y
// CORPORATE_ADMIN. Conceder a un analista de precios la funcion del modulo
// no le abria nada: la ruta preguntaba el rol, no las funciones. Ahora
// concede quien tenga la accion del modulo O siga estando en la lista, y
// queda registrado cual de los dos decidio.
//
// No se quita a nadie: los dos administradores siguen pasando por la puerta
// heredada aunque no tengan ninguna funcion configurada.
const admCrear  = requirePermOrLevel("price-center", "CREAR",  ADMINS);
const admEditar = requirePermOrLevel("price-center", "EDITAR", ADMINS);
const admAnular = requirePermOrLevel("price-center", "ANULAR", ADMINS);

// POST /price-center/products
router.post("/products", admCrear, (req, res) => {
  const b = req.body;
  if (!b.category_slug || !b.name_es) return res.status(400).json({ error: "category_slug y name_es requeridos" });
  // GOS-25 · Los precios faltaban por validar en LOS DOS caminos, no solo en
  // el PATCH. Un producto nuevo con fob_price = "4,50" —con coma, que es como
  // se escribe en Colombia— se guardaba como texto y rompía la cotización.
  const maloNum = camposNumericos(b, PRECIOS_PRODUCTO);
  if (maloNum) return res.status(400).json({ error: maloNum });
  const result = db.prepare(`
    INSERT INTO pc_products (category_slug, name_es, name_en, commercial_name, subcategory,
      origin_countries, fob_price, cif_price, incoterms, moq, packaging, units_per_box,
      net_weight, gross_weight, shelf_life, hs_code, container_capacity, image_url, images,
      certifications, availability, export_notes, price_updated_at, supplier_name, ports,
      reefer_required, frozen_required, cargo_type, pallet_config, loading_config, market_segments, specs)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),?,?,?,?,?,?,?,?,?)
  `).run(
    b.category_slug, b.name_es, b.name_en||null, b.commercial_name||null, b.subcategory||null,
    JSON.stringify(b.origin_countries||[]), b.fob_price||null, b.cif_price||null,
    JSON.stringify(b.incoterms||["FOB","CFR","CIF"]), b.moq||null, b.packaging||null,
    b.units_per_box||null, b.net_weight||null, b.gross_weight||null, b.shelf_life||null,
    b.hs_code||null, b.container_capacity||null, b.image_url||null,
    JSON.stringify(b.images||[]), JSON.stringify(b.certifications||[]),
    b.availability||"available", b.export_notes||null, b.supplier_name||null,
    JSON.stringify(b.ports||[]), b.reefer_required?1:0, b.frozen_required?1:0,
    b.cargo_type||"Dry Cargo", b.pallet_config||null, b.loading_config||null,
    JSON.stringify(b.market_segments||[]), JSON.stringify(b.specs||{})
  );
  res.status(201).json(formatProduct(db.prepare("SELECT * FROM pc_products WHERE id=?").get(result.lastInsertRowid)));
});

// PATCH /price-center/products/:id
router.patch("/products/:id", admEditar, (req, res) => {
  const b = req.body;
  const existing = db.prepare("SELECT * FROM pc_products WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "Producto no encontrado" });

  const sets = []; const params = [];
  const scalarFields = ["category_slug","name_es","name_en","commercial_name","fob_price","cif_price","moq",
    "packaging","shelf_life","hs_code","container_capacity","image_url","availability","export_notes",
    "supplier_name","reefer_required","frozen_required","cargo_type","pallet_config","loading_config"];
  const jsonFields = ["origin_countries","incoterms","images","certifications","ports","market_segments","specs"];

  // GOS-25 · Antes de tocar nada: los dos precios tienen que ser números.
  // Un texto se guarda como texto en la columna REAL por afinidad de SQLite y
  // revienta al cotizar, en otra pantalla y otro día.
  const maloNum = camposNumericos(b, PRECIOS_PRODUCTO);
  if (maloNum) return res.status(400).json({ error: maloNum });

  const priceChanged = (b.fob_price !== undefined && b.fob_price !== existing.fob_price) ||
                       (b.cif_price !== undefined && b.cif_price !== existing.cif_price);

  for (const f of scalarFields) if (b[f] !== undefined) { sets.push(`${f} = ?`); params.push(b[f]); }
  for (const f of jsonFields)   if (b[f] !== undefined) { sets.push(`${f} = ?`); params.push(JSON.stringify(b[f])); }
  if (priceChanged) sets.push("price_updated_at = datetime('now')");
  sets.push("updated_at = datetime('now')");
  params.push(req.params.id);

  db.prepare(`UPDATE pc_products SET ${sets.join(",")} WHERE id = ?`).run(...params);

  // Log price history entries
  if (priceChanged) {
    const insertHist = db.prepare(
      "INSERT INTO pc_price_history (product_id, field, old_value, new_value, changed_by, reason) VALUES (?,?,?,?,?,?)"
    );
    const reason = b.change_reason || null;
    if (b.fob_price !== undefined && b.fob_price !== existing.fob_price) {
      insertHist.run(req.params.id, "fob_price", existing.fob_price, b.fob_price, req.user.username, reason);
    }
    if (b.cif_price !== undefined && b.cif_price !== existing.cif_price) {
      insertHist.run(req.params.id, "cif_price", existing.cif_price, b.cif_price, req.user.username, reason);
    }
  }

  res.json(formatProduct(db.prepare("SELECT * FROM pc_products WHERE id=?").get(req.params.id)));
});

// DELETE /price-center/products/:id  (archive — soft delete)
router.delete("/products/:id", admAnular, (req, res) => {
  db.prepare("UPDATE pc_products SET active = 0, updated_at = datetime('now') WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

// POST /price-center/products/:id/restore
router.post("/products/:id/restore", admEditar, (req, res) => {
  // Restaurar un producto que no existe no actualiza nada, el SELECT devuelve
  // undefined y `formatProduct` revienta al leer `origin_countries`. Es un
  // 404, no un 500. La ruta hermana /duplicate ya lo comprobaba; esta no.
  const existe = db.prepare("SELECT id FROM pc_products WHERE id = ?").get(req.params.id);
  if (!existe) return res.status(404).json({ error: "Producto no encontrado" });

  db.prepare("UPDATE pc_products SET active = 1, updated_at = datetime('now') WHERE id = ?").run(req.params.id);
  res.json(formatProduct(db.prepare("SELECT * FROM pc_products WHERE id=?").get(req.params.id)));
});

// POST /price-center/products/:id/duplicate
router.post("/products/:id/duplicate", admCrear, (req, res) => {
  const src = db.prepare("SELECT * FROM pc_products WHERE id = ?").get(req.params.id);
  if (!src) return res.status(404).json({ error: "Producto no encontrado" });
  const result = db.prepare(`
    INSERT INTO pc_products (category_slug, name_es, name_en, commercial_name, subcategory,
      origin_countries, fob_price, cif_price, incoterms, moq, packaging, units_per_box,
      net_weight, gross_weight, shelf_life, hs_code, container_capacity, image_url, images,
      certifications, availability, export_notes, supplier_name, ports,
      reefer_required, frozen_required, cargo_type, pallet_config, loading_config, market_segments, specs)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    src.category_slug, `${src.name_es} (copia)`, src.name_en, src.commercial_name, src.subcategory,
    src.origin_countries, src.fob_price, src.cif_price, src.incoterms, src.moq, src.packaging,
    src.units_per_box, src.net_weight, src.gross_weight, src.shelf_life, src.hs_code,
    src.container_capacity, src.image_url, src.images, src.certifications,
    src.availability, src.export_notes, src.supplier_name, src.ports,
    src.reefer_required, src.frozen_required, src.cargo_type, src.pallet_config,
    src.loading_config, src.market_segments, src.specs
  );
  res.status(201).json(formatProduct(db.prepare("SELECT * FROM pc_products WHERE id=?").get(result.lastInsertRowid)));
});

// POST /price-center/products/bulk
router.post("/products/bulk", admEditar, (req, res) => {
  const { ids, action } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: "ids requeridos" });
  const placeholders = ids.map(() => "?").join(",");
  if (action === "archive") {
    db.prepare(`UPDATE pc_products SET active = 0, updated_at = datetime('now') WHERE id IN (${placeholders})`).run(...ids);
  } else if (action === "restore") {
    db.prepare(`UPDATE pc_products SET active = 1, updated_at = datetime('now') WHERE id IN (${placeholders})`).run(...ids);
  } else if (action === "delete") {
    db.prepare(`DELETE FROM pc_products WHERE id IN (${placeholders})`).run(...ids);
  } else {
    return res.status(400).json({ error: "action debe ser archive, restore o delete" });
  }
  res.json({ ok: true, affected: ids.length });
});

// POST /price-center/categories
router.post("/categories", admCrear, (req, res) => {
  const { slug, name_es, name_en, icon, color, parent_slug, sort_order } = req.body;
  if (!slug || !name_es || !name_en) return res.status(400).json({ error: "slug, name_es, name_en requeridos" });
  db.prepare("INSERT INTO pc_categories (slug,name_es,name_en,icon,color,parent_slug,sort_order) VALUES (?,?,?,?,?,?,?)")
    .run(slug, name_es, name_en, icon||"ti-package", color||"#1B2A4A", parent_slug||null, sort_order||0);
  res.status(201).json({ ok: true });
});

// PATCH /price-center/categories/:id
router.patch("/categories/:id", admEditar, (req, res) => {
  const { name_es, name_en, icon, color, sort_order, active } = req.body;
  const sets = []; const p = [];
  if (name_es !== undefined)    { sets.push("name_es=?"); p.push(name_es); }
  if (name_en !== undefined)    { sets.push("name_en=?"); p.push(name_en); }
  if (icon !== undefined)       { sets.push("icon=?");    p.push(icon); }
  if (color !== undefined)      { sets.push("color=?");   p.push(color); }
  if (sort_order !== undefined) { sets.push("sort_order=?"); p.push(sort_order); }
  if (active !== undefined)     { sets.push("active=?");  p.push(active); }
  if (!sets.length) return res.status(400).json({ error: "Nada que actualizar" });
  p.push(req.params.id);
  db.prepare(`UPDATE pc_categories SET ${sets.join(",")} WHERE id=?`).run(...p);
  res.json({ ok: true });
});

// POST /price-center/breeds
router.post("/breeds", admCrear, (req, res) => {
  const { species, name, name_en, origin_countries, avg_weight_kg, weight_range, cargo_type, notes } = req.body;
  if (!species || !name) return res.status(400).json({ error: "species y name requeridos" });
  // GOS-250 · El peso promedio de la raza. Es el dato con el que se estima
  // cuántas cabezas caben en un embarque y cuánto va a pesar, así que un
  // promedio de 1,5 kg en vez de 450 convierte la estimación en nada.
  const numB = cifrasDelCuerpo(req.body, { avg_weight_kg: {} });
  if (!numB.ok) return res.status(400).json(numB.error);
  const r = db.prepare("INSERT INTO pc_breeds (species,name,name_en,origin_countries,avg_weight_kg,weight_range,cargo_type,notes) VALUES (?,?,?,?,?,?,?,?)")
    .run(species.toUpperCase(), name, name_en||null, JSON.stringify(origin_countries||[]), numB.vals.avg_weight_kg, weight_range||null, cargo_type||"Live Animals", notes||null);
  res.status(201).json({ id: r.lastInsertRowid, ok: true });
});

module.exports = router;
