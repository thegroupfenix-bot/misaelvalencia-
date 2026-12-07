"use strict";
const express=require("express");
const db=require("../db/database");
const {authenticate}=require("../middleware/auth");
const {requireLevel}=require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const M = require("../services/money");
const router=express.Router();
router.use(authenticate);

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
const verEjec = requirePermOrLevel("management", "VER", 65);

router.get("/executive",verEjec,(_req,res)=>{
  const scalar=(sql,...args)=>db.prepare(sql).get(...args)?.value || 0;
  const openAlerts=scalar("SELECT COUNT(*) value FROM operational_alerts WHERE status='open'");
  const pendingRequests=scalar("SELECT COUNT(*) value FROM purchase_requests WHERE status IN ('draft','submitted')");
  const pendingOrders=scalar("SELECT COUNT(*) value FROM purchase_orders WHERE status IN ('issued','partially_received')");
  const lowStock=scalar(`SELECT COUNT(*) value FROM (
    SELECT i.id,w.id,COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity ELSE 0 END),0) physical
    FROM inventory_items i CROSS JOIN warehouses w LEFT JOIN inventory_movements m ON m.item_id=i.id AND m.warehouse_id=w.id
    WHERE i.active=1 AND w.active=1 GROUP BY i.id,w.id HAVING physical < i.minimum_stock
  )`);
  const inventoryValueCrudo=scalar(`SELECT COALESCE(SUM(CASE WHEN movement_type IN ('receipt','transfer_in','adjustment_in') THEN quantity*unit_cost WHEN movement_type IN ('issue','transfer_out','adjustment_out') THEN -quantity*unit_cost ELSE 0 END),0) value FROM inventory_movements`);

  // DOS COSAS DISTINTAS, Y LA SEGUNDA ES LA GRAVE.
  //
  // La primera: la suma viene de columnas REAL y acumula el error de cada
  // movimiento. Se redondea en el borde.
  //
  // La segunda: `inventory_movements` NO guarda moneda. La hereda de la orden
  // de compra que la origino, y las ordenes si tienen moneda. Si hay ordenes
  // en monedas distintas, esta suma esta sumando pesos con dolares y el
  // numero no significa nada —y no se nota, porque sale un numero.
  //
  // No se inventa una respuesta: se mide. Si detecta mas de una moneda detras
  // de los movimientos, lo DICE en la respuesta en lugar de callarlo. Que
  // hacer con eso —convertir a una moneda de presentacion con que TRM, o
  // mostrar el valor separado por moneda— es decision del propietario, y esta
  // como pregunta en docs/COLA_DE_TRABAJO.md.
  const monedasInventario = db.prepare(`SELECT DISTINCT o.currency AS c
    FROM inventory_movements m
    JOIN goods_receipts g ON g.id = m.reference_id AND m.reference_type = 'goods_receipt'
    JOIN purchase_orders o ON o.id = g.purchase_order_id
    WHERE o.currency IS NOT NULL`).all().map(r => r.c);
  const monedaInventario = monedasInventario.length === 1
    ? monedasInventario[0] : M.DEFAULT_CURRENCY;
  const inventoryValue = M.roundAggregate(inventoryValueCrudo, monedaInventario);
  const overdueOrders=db.prepare(`SELECT o.id,o.code,o.supplier_name,o.expected_date,o.status,
    CAST(julianday('now')-julianday(o.expected_date) AS INTEGER) late_days
    FROM purchase_orders o WHERE o.expected_date IS NOT NULL AND date(o.expected_date)<date('now')
    AND o.status IN ('issued','partially_received') ORDER BY o.expected_date LIMIT 50`).all();
  const inventoryByWarehouse=db.prepare(`SELECT w.id,w.code,w.name,
    COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity*m.unit_cost WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity*m.unit_cost ELSE 0 END),0) value
    FROM warehouses w LEFT JOIN inventory_movements m ON m.warehouse_id=w.id WHERE w.active=1 GROUP BY w.id ORDER BY value DESC`).all()
    .map(w => ({ ...w, value: M.roundAggregate(w.value, monedaInventario) }));
  const openTasks=db.prepare(`SELECT t.id,t.title,t.module,t.department,t.deadline,t.priority,u.name assigned_name
    FROM tasks t LEFT JOIN users u ON u.id=t.assigned_to
    WHERE t.status NOT IN ('completed','approved','rejected') ORDER BY CASE WHEN t.deadline<datetime('now') THEN 0 ELSE 1 END,t.deadline LIMIT 25`).all();
  res.json({generated_at:new Date().toISOString(),kpis:{open_alerts:openAlerts,pending_purchase_requests:pendingRequests,pending_purchase_orders:pendingOrders,low_stock_items:lowStock,inventory_value:inventoryValue,
      inventory_currency:monedaInventario,
      // Quien lea el tablero tiene derecho a saber que el numero suma monedas
      // distintas. Un total sin moneda parece exacto y no lo es.
      inventory_mixed_currencies:monedasInventario.length>1,
      inventory_currencies_found:monedasInventario},
    overdue_orders:overdueOrders,inventory_by_warehouse:inventoryByWarehouse,open_tasks:openTasks});
});
module.exports=router;
