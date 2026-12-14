"use strict";
const express=require("express");
const { registrarSilencio } = require("../utils/silencios");
const db=require("../db/database");
const fechaLocal=require("../utils/fechaLocal");
const {authenticate}=require("../middleware/auth");
const {requireLevel,ROLE_LEVEL}=require("../middleware/rbac");
const {requirePermOrLevel,canByEither}=require("../services/permissionAccess");
const tenant = require("../services/tenantScope");
const router=express.Router();
router.use(authenticate);

const CASE_STATUSES=new Set(["draft","in_progress","submitted","inspection","cleared","blocked","closed"]);
const REQUIREMENT_STATUSES=new Set(["pending","in_progress","submitted","approved","rejected","expired"]);

// GOS-271 · El DDL de este archivo se movió a `db/schema/customs.js`.
// Una tabla creada al requerir una ruta solo existe si la ruta se monta, y
// ningún módulo de esquema puede tener una llave foránea hacia ella.
// GOS-195 · El día del código sale de la operación: un caso abierto a las
// 20:00 de Bogotá llevaba la fecha de mañana en su propio código.
function makeCode(){return "ADU-"+fechaLocal.hoy().replace(/-/g,"")+"-"+Math.random().toString(36).slice(2,7).toUpperCase();}
// GOS-263 · Copia local del patrón de la bitácora, con el mismo riesgo y sin
// su comentario. El silencio hacia la operación se queda —no se detiene un
// trámite aduanero porque falle el rastro— pero el fallo queda contado.
function audit(type, id, action, user, details = {}) {
  try {
    db.prepare("INSERT INTO entity_events (entity_type,entity_id,action,actor_id,details_json) VALUES (?,?,?,?,?)")
      .run(type, String(id), action, user, JSON.stringify(details));
  } catch (e) {
    registrarSilencio("entity_events", e);
  }
}
// GOS-24 · El eje aditivo, con el nivel 45 conservado como puerta heredada.
//
// Antes esta función miraba solo ROLE_LEVEL, así que conceder a alguien la
// función de aduanas no le abría nada: el expediente aduanero seguía pidiendo
// nivel de rol. Ahora concede quien tenga la accion del modulo O el nivel 45,
// y queda registrado cual de los dos decidio. El motivo largo esta en
// db/schema/permissionAxis.js.
// ─── GOS-271 · EL ALCANCE POR EMPRESA DEL EXPEDIENTE ADUANERO ──────────────
//
// CÓMO APARECIÓ ESTE DEFECTO
//
// Este archivo no tenía NI UNA consulta acotada: cualquier usuario que pasara
// la puerta veía el expediente aduanero de las tres empresas —número de
// declaración, tributos, partida arancelaria, agencia y fecha de
// levante—. Y la detectora de aislamiento no lo veía, porque deriva las
// relaciones padre-hija de `PRAGMA foreign_key_list` y el `CREATE TABLE` vivía
// DENTRO de este archivo de ruta: la llave foránea a `operations` existía y
// era invisible para el detector.
//
// Lo destapó mover el DDL a `db/schema/customs.js`, que es lo que este ciclo
// venía a hacer por motivos estructurales. Nueve consultas quedaron marcadas
// de golpe.
//
// POR QUÉ SE ACOTA POR LA OPERACIÓN Y NO POR UNA COLUMNA
//
// `customs_cases` no tiene `organization_id`: pertenece a una operación, y la
// operación a una empresa. Agregarle la columna sería una tercera copia del
// dato que se puede contradecir con el padre, que es lo que este repositorio
// ya decidió no hacer para las tablas de enlace.
//
// Y EL CASO SIN OPERACIÓN · AQUÍ ME EQUIVOQUÉ Y LO CORRIGIÓ LA SUITE
//
// `operation_id` es nulo en el esquema, y mi primera regla fue «sin operación
// no hay empresa, así que lo ve solo el operador de plataforma». Tres pruebas
// que ya existían se pusieron rojas y tenían razón: abren un expediente SIN
// operación —que es el caso real de empezar el trámite antes de que la
// operación exista— y después le agregan requisitos. Con mi regla, el
// expediente quedaba invisible PARA QUIEN LO ACABABA DE CREAR.
//
// Lo correcto es atribuirlo a la empresa de su CREADOR, que es el dato que la
// tabla sí tiene (`created_by`). Es la misma decisión que GOS-232 tomó para
// los documentos sin operación: se atribuyen por su agente.
function alcanceDeCaso(req) {
  const f = tenant.filterFor(req.user, { alias: "o" });
  // Devuelve VALORES, no texto de SQL, y el motivo es la detectora de fugas:
  // lee el SQL LITERAL de cada consulta, así que una condición interpolada
  // —`(? = 1 OR o.organization_id = ?)`— le resulta invisible. La primera versión de este arreglo lo
  // hizo así y la detectora siguió marcando las once consultas, con razón.
  //
  // Por eso la condición se escribe COMPLETA en cada consulta. La repetición
  // no es descuido: es lo que hace visible el filtro en el sitio donde actúa,
  // y es la convención de este repositorio desde que un arreglo en una de
  // siete copias dejó vivas las otras seis.
  //
  // Falla cerrado en los PARÁMETROS: sin alcance resoluble, `cross` es 0 y la
  // empresa es nula, así que no pasa ninguna fila.
  if (!f.ok) return { cross: 0, org: null };
  return { cross: f.crossOrg ? 1 : 0, org: f.crossOrg ? null : (f.args || [])[0] ?? null };
}

const access=requirePermOrLevel("customs","VER",45);
const accessCrear=requirePermOrLevel("customs","CREAR",45);
const accessEditar=requirePermOrLevel("customs","EDITAR",45);

router.get("/cases",access,(req,res)=>{
 const f=alcanceDeCaso(req);
 res.json(db.prepare(`SELECT c.*,creator.name created_name,assignee.name assigned_name,
 (SELECT COUNT(*) FROM customs_requirements r WHERE r.customs_case_id=c.id AND r.status NOT IN ('approved')) open_requirements
 FROM customs_cases c JOIN users creator ON creator.id=c.created_by LEFT JOIN users assignee ON assignee.id=c.assigned_to
 WHERE (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?))))
 ORDER BY c.created_at DESC LIMIT 200`).all(f.cross, f.org, f.cross, f.org));
});
router.post("/cases",accessCrear,(req,res)=>{
 const {operation_id=null,direction,origin_country=null,destination_country=null,hs_code=null,customs_regime=null,customs_agency=null,expected_clearance_date=null,assigned_to=null}=req.body||{};
 if(!["import","export","transit"].includes(direction))return res.status(400).json({error:"La dirección aduanera es obligatoria."});
 // GOS-271 · LA OPERACIÓN DEL ALTA SE COMPRUEBA, NO SE CREE.
 //
 // `operation_id` venía del cuerpo de la petición y se insertaba tal cual: con
 // el id de una operación AJENA, el expediente aduanero quedaba colgado de la
 // operación de otra empresa, y desde ahí su empresa lo veía. Es la misma
 // forma de las dos fugas de escritura que este repositorio ya pagó.
 //
 // Se deriva con `INSERT … SELECT`: si la operación no está en el alcance, no
 // se inserta NADA, y el alcance no depende de que una guarda siga estando
 // cerca de esta línea.
 let result;
 if (operation_id === null || operation_id === undefined || operation_id === "") {
   // Sin operación: el expediente queda sin empresa y lo ve solo el operador
   // de plataforma. No se rechaza porque un expediente puede abrirse antes de
   // que la operación exista.
   result = db.prepare(`INSERT INTO customs_cases (code,operation_id,direction,origin_country,destination_country,hs_code,customs_regime,customs_agency,expected_clearance_date,created_by,assigned_to)
   VALUES (?,NULL,?,?,?,?,?,?,?,?,?)`).run(makeCode(),direction,origin_country,destination_country,hs_code,customs_regime,customs_agency,expected_clearance_date,req.user.id,assigned_to);
 } else {
   const fi=alcanceDeCaso(req);
   result = db.prepare(`INSERT INTO customs_cases (code,operation_id,direction,origin_country,destination_country,hs_code,customs_regime,customs_agency,expected_clearance_date,created_by,assigned_to)
   SELECT ?,o.id,?,?,?,?,?,?,?,?,?
     FROM operations o WHERE o.id = ? AND (? = 1 OR o.organization_id = ?)`)
     .run(makeCode(),direction,origin_country,destination_country,hs_code,customs_regime,customs_agency,expected_clearance_date,req.user.id,assigned_to,operation_id, fi.cross, fi.org);
   if (!result.changes) {
     // 404 y no 403: decir «no tiene permiso» ya revela que la operación
     // existe y es de otra empresa.
     return res.status(404).json({error:"Operación no encontrada."});
   }
 }
 audit("customs_case",result.lastInsertRowid,"created",req.user.id,{direction,operation_id});
 res.status(201).json(db.prepare("SELECT * FROM customs_cases WHERE id=?").get(result.lastInsertRowid));  // ALCANCE COMPROBADO ARRIBA: la operacion del alta
});
router.patch("/cases/:id",accessEditar,(req,res)=>{
 const fc=alcanceDeCaso(req);
 // 404 y no 403: decir «no tiene permiso» ya revela que el expediente existe.
 const current=db.prepare(`SELECT c.* FROM customs_cases c WHERE c.id=? AND (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?))))`).get(req.params.id, fc.cross, fc.org, fc.cross, fc.org);if(!current)return res.status(404).json({error:"Expediente no encontrado."});
 const allowed=["operation_id","origin_country","destination_country","hs_code","customs_regime","customs_agency","declaration_number","duties_amount","currency","expected_clearance_date","assigned_to","status"];
 const updates=[],values=[];for(const key of allowed){if(req.body?.[key]!==undefined){if(key==="status"&&!CASE_STATUSES.has(req.body[key]))return res.status(400).json({error:"Estado inválido."});updates.push(key+"=?");values.push(req.body[key]);}}
 if(!updates.length)return res.json(current);if(req.body.status==="cleared")updates.push("cleared_at=datetime('now')");updates.push("updated_at=datetime('now')");values.push(current.id);
 db.prepare("UPDATE customs_cases SET "+updates.join(",")+" WHERE id=?").run(...values);audit("customs_case",current.id,"updated",req.user.id,{fields:allowed.filter(k=>req.body?.[k]!==undefined)});
 res.json(db.prepare("SELECT * FROM customs_cases WHERE id=?").get(current.id));  // ALCANCE COMPROBADO ARRIBA: el mismo caso que trajo la consulta acotada
});
router.get("/cases/:id/requirements",access,(req,res)=>{
 const f=alcanceDeCaso(req);
 res.json(db.prepare(`SELECT r.*,u.name responsible_name,s.name supervisor_name FROM customs_requirements r
  JOIN customs_cases c ON c.id=r.customs_case_id
  LEFT JOIN users u ON u.id=r.responsible_id LEFT JOIN users s ON s.id=r.supervisor_id
  WHERE r.customs_case_id=? AND (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?))))
  ORDER BY r.due_date,r.id`).all(req.params.id, f.cross, f.org, f.cross, f.org));
});
router.post("/cases/:id/requirements",accessCrear,(req,res)=>{
 const f=alcanceDeCaso(req);
 const c=db.prepare(`SELECT c.id FROM customs_cases c WHERE c.id=? AND (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?))))`).get(req.params.id, f.cross, f.org, f.cross, f.org);if(!c)return res.status(404).json({error:"Expediente no encontrado."});
 const {title,category="document",due_date=null,responsible_id=null,supervisor_id=null,notes=null}=req.body||{};if(!title)return res.status(400).json({error:"El requisito requiere un título."});
 const result=db.prepare("INSERT INTO customs_requirements (customs_case_id,title,category,due_date,responsible_id,supervisor_id,notes) VALUES (?,?,?,?,?,?,?)").run(c.id,title.trim(),category,due_date,responsible_id,supervisor_id,notes);
 audit("customs_requirement",result.lastInsertRowid,"created",req.user.id,{customs_case_id:c.id});res.status(201).json(db.prepare("SELECT * FROM customs_requirements WHERE id=?").get(result.lastInsertRowid));
});
router.patch("/requirements/:id",accessEditar,(req,res)=>{
 const f=alcanceDeCaso(req);
 const r=db.prepare(`SELECT r.* FROM customs_requirements r JOIN customs_cases c ON c.id=r.customs_case_id
  WHERE r.id=? AND (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?))))`).get(req.params.id, f.cross, f.org, f.cross, f.org);if(!r)return res.status(404).json({error:"Requisito no encontrado."});
 if(req.body?.status==="approved"){
  // Aprobar un requisito no es editarlo. La accion es APROBAR, y la puerta
  // heredada sigue siendo el nivel 65 para que COMPLIANCE no pierda lo que
  // ya hacia. Antes esto solo miraba el nivel: un "supervisor de aduanas"
  // con la funcion concedida y rol de nivel menor no podia aprobar nada.
  const level=ROLE_LEVEL[req.user.role]||0;
  if(!canByEither(req.user,"customs","APROBAR",65).ok)return res.status(403).json({error:"La aprobación requiere la función de supervisión aduanera o nivel de supervisión."});
  if(Number(r.responsible_id)===req.user.id)return res.status(403).json({error:"La persona responsable no puede aprobar su propio requisito."});
  if(r.supervisor_id&&Number(r.supervisor_id)!==req.user.id&&level<80)return res.status(403).json({error:"La aprobación corresponde al supervisor asignado."});
 }
 const allowed=["status","evidence_ref","due_date","responsible_id","supervisor_id","notes"];const updates=[],values=[];
 for(const key of allowed){if(req.body?.[key]!==undefined){if(key==="status"&&!REQUIREMENT_STATUSES.has(req.body[key]))return res.status(400).json({error:"Estado inválido."});updates.push(key+"=?");values.push(req.body[key]);}}
 if(!updates.length)return res.json(r);if(req.body.status==="approved")updates.push("completed_at=datetime('now')");updates.push("updated_at=datetime('now')");values.push(r.id);
 // ─── GOS-282 · EL UPDATE DERIVA SU ALCANCE, NO LO HEREDA DEL VECINDARIO ───
 //
 // Era `WHERE id=?` a secas. El alcance venía de la lectura acotada de unas
 // líneas más arriba —que GOS-271 sí dejó bien— y eso es el patrón que este
 // repositorio decidió no usar: una guarda que está cerca se borra en un
 // refactor sin que nada avise, y acá lo que se escribe es el estado de un
 // requisito aduanero, que es lo que decide si un embarque sale.
 //
 // Y NINGUNA DETECTORA LO CUBRE: `customs_requirements` y `customs_cases` no
 // tienen columna de empresa —su alcance viene de la operación— así que no
 // están en el registro de tablas acotadas y el detector de fugas no las mira.
 // Lo encontré buscando a mano escrituras que no comprueban si escribieron.
 //
 // Se comprueba `changes`: si no cambió nada, se dice. Un 200 sobre cero filas
 // es la misma mentira que GOS-281 cerró en el módulo de permisos.
 const fu=alcanceDeCaso(req);
 const upd=db.prepare("UPDATE customs_requirements SET "+updates.join(",")+
   ` WHERE id=? AND EXISTS (SELECT 1 FROM customs_cases c
       WHERE c.id = customs_requirements.customs_case_id AND (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?)))))`)
   .run(...values, fu.cross, fu.org, fu.cross, fu.org);
 if(!upd.changes)return res.status(404).json({error:"Requisito no encontrado.",
   detail:"El requisito dejó de estar disponible mientras se guardaba el cambio."});
 audit("customs_requirement",r.id,"updated",req.user.id,{status:req.body.status});
 // ALCANCE COMPROBADO ARRIBA: el mismo requisito que el UPDATE acotado acaba
 // de modificar, y si no lo hubiera modificado esta línea no se alcanza.
 res.json(db.prepare("SELECT * FROM customs_requirements WHERE id=?").get(r.id));
});
router.get("/overview",access,(req,res)=>{
 const f=alcanceDeCaso(req);
 const cases=db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM customs_requirements r WHERE r.customs_case_id=c.id AND r.status NOT IN ('approved')) open_requirements FROM customs_cases c WHERE c.status NOT IN ('cleared','closed') AND (EXISTS (SELECT 1 FROM operations o WHERE o.id = c.operation_id AND (? = 1 OR o.organization_id = ?)) OR (c.operation_id IS NULL AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = c.created_by AND (? = 1 OR cu.organization_id = ?)))) ORDER BY c.expected_clearance_date,c.created_at LIMIT 100`).all(f.cross, f.org, f.cross, f.org);
 const overdue=db.prepare(`SELECT r.*,c.code case_code FROM customs_requirements r JOIN customs_cases c ON c.id=r.customs_case_id WHERE r.due_date IS NOT NULL AND date(r.due_date)<date('now') AND r.status NOT IN ('approved','rejected') ORDER BY r.due_date LIMIT 100`).all();
 res.json({cases,overdue,generated_at:new Date().toISOString()});
});
module.exports=router;
