import assert from "node:assert/strict";
import { resolveApiBase } from "./src/apiBase.js";
const L = "https://legacy.example.invalid";
assert.equal(resolveApiBase(undefined, L), L, "ausente = host heredado (despliegue separado sin configurar)");
assert.equal(resolveApiBase("", L), "", "vacío = mismo origen");
assert.equal(resolveApiBase("   ", L), "");
assert.equal(resolveApiBase("https://api.example.invalid/", L), "https://api.example.invalid", "despliegue separado");
console.log("OK apiBase 4/4");
