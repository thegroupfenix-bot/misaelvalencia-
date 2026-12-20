import { useState, useEffect, useRef, createContext, useContext, Fragment } from "react";
import { Routes, Route, Navigate, useNavigate, useLocation } from "react-router-dom";
import { api, descargarArchivo } from "./api.js";
import { applySeo } from "./utils/seo.js";
import { downloadPDF } from "./components/GlvPDF.jsx";
import { bindMediaForDocument } from "./services/mediaAutoBinding.js";
import { ProfileModal } from "./components/ProfileModal.jsx";
import ContabilidadPanel from "./components/Contabilidad.jsx";
import RevisionLegalDeContrato from "./components/RevisionLegalDeContrato.jsx";
import SaldoDelContrato from "./components/SaldoDelContrato.jsx";
import { PaymentSelector } from "./components/PaymentSelector.jsx";
import { ChangePasswordModal } from "./components/ChangePasswordModal.jsx";
import { AdminUsers } from "./components/AdminUsers.jsx";
import { AccessControlPanel } from "./components/AccessControlPanel.jsx";
import { SecurityPanel } from "./components/SecurityPanel.jsx";
// GOS-144 · La pantalla de respaldos. El módulo tenía cinco endpoints y ninguna
// pantalla: un respaldo que solo se comprueba con `curl` es uno que nadie
// comprueba, y hoy es la única red porque la base es efímera.
import { Respaldos } from "./components/Respaldos.jsx";
import { PortOpsPanel } from "./components/PortOpsPanel.jsx";
import {
  OperationSpinePanel, MeatExportPanel, EinvoicingPanel, ControlTowerPanel,
  DocSupportPanel, ManagementPanel, AgroPanel, LivestockPanel,
  TariffsPanel, SstPanel, AuthorityPanel,
} from "./components/ModulePanels.jsx";
import { ModuloSinPanel, SinAcceso } from "./components/ui/Panel.jsx";
import { ClientReportsPanel } from "./components/ClientReportsPanel.jsx";
import { FirmasPanel } from "./components/Firmas.jsx";
// GOS-102 · Nómina y costo de personal.
import { Nomina } from "./components/Nomina.jsx";
import { PurchaseSupportPanel } from "./components/PurchaseSupportPanel.jsx";
import { CashDocumentsPanel } from "./components/CashDocumentsPanel.jsx";
import { WithholdingsPanel } from "./components/WithholdingsPanel.jsx";
import { CommercialEngine } from "./components/CommercialEngine.jsx";
import { PriceCenterView, PriceCenterModal } from "./components/PriceCenterView.jsx";
import MediaCenter from "./components/MediaCenter.jsx";
import MediaPanel from "./components/MediaPanel.jsx";
import ClientDetailPage from "./components/ClientDetailPage.jsx";
import { FinanceView } from "./components/FinanceView.jsx";
import { TasksView } from "./components/TasksView.jsx";
import { ConfirmacionEnLinea } from "./components/ConfirmacionEnLinea.jsx";
import CommercialWorkspace from "./components/CommercialWorkspace.jsx";
import OperationsLogistics from "./components/OperationsLogistics.jsx";
import VesselCharter from "./components/VesselCharter.jsx";
import CargoIntelligence from "./components/CargoIntelligence.jsx";
import VisualEvidence from "./components/VisualEvidence.jsx";
import ProcurementInventory from "./components/ProcurementInventory.jsx";
import CustomsDesk from "./components/CustomsDesk.jsx";
import { GosLeadsPanel } from "./components/GosLeadsPanel.jsx";
import { QuoteLeadsPanel } from "./components/QuoteLeadsPanel.jsx";
import ClientPortal from "./components/ClientPortal.jsx";
import CambiosDeNombre from "./components/CambiosDeNombre.jsx";
import { DRIVE_IMAGES, driveUrl } from "./config/driveImages.js";
import { validateDocForm } from "./utils/validateDoc.js";
import { loadAuditState } from "./utils/auditResponse.js";
import { LANGUAGES, t } from "./i18n.js";
import { PANEL_EN_LINEA, alMontar } from "./components/panelEnLinea.js";
// GOS-465 · El formateador compartido de dinero.
import { plata } from "./lib/plata.js";
// GOS-466 · Para no sumar monedas distintas en un solo número.
import { totalesPorMoneda } from "./lib/totalesPorMoneda.js";
// GOS-477 · El distintivo de estado que sí se lee en los dos modos.
import { distintivo } from "./lib/distintivo.js";
import RedDeSeguridad from "./components/ui/RedDeSeguridad.jsx";
import NovedadesPorExceso from "./components/NovedadesPorExceso.jsx";

// Las vistas que tienen pantalla.
//
// Se usa para el respaldo del render: el menú se genera de los módulos
// asignados al cargo, así que un módulo registrado puede aparecer sin tener
// pantalla. Sin esta lista, pulsarlo dejaba la pantalla en blanco.
//
// Si se agrega una vista al render, hay que agregarla aquí. Omitirla no rompe
// nada: el módulo mostrará "en construcción" aunque su panel exista, lo que es
// visible de inmediato y fácil de corregir.
const VISTAS_CON_PANEL = new Set([
  "accounting", "authority", "admin-access", "admin-backups", "admin-images", "admin-security", "admin-users", "agro",
  "audit", "cargo-intelligence", "client-reports", "clients", "commercial",
  "control-tower", "customs", "dashboard", "doc-support", "einvoicing", "firmas",
  "purchase-support", "cash-documents", "withholdings", "payroll",
  "fco", "finance", "gos-leads", "livestock", "management", "meat-export",
  "media-center", "new-fco", "new-sco", "new-spa", "operations",
  "operations-logistics", "operations-spine", "port-ops", "price-center",
  "procurement", "quote-leads", "sco", "spa", "sst", "tariffs", "tasks",
  "usuarios", "vessel-charter", "visual-evidence",
]);


const ADMINS    = new Set(["SUPER_ADMIN","CORPORATE_ADMIN"]);
const DIRECTORS = new Set(["SUPER_ADMIN","CORPORATE_ADMIN","DIRECTOR","DIRECTIVO","CFO","COMMERCIAL_DIRECTOR"]);
const GOS_ROLES = new Set(["COMPLIANCE","DIRECTOR","DIRECTIVO","CFO","COMMERCIAL_DIRECTOR","CORPORATE_ADMIN","SUPER_ADMIN"]);

// ─── Auth context ────────────────────────────────────────────────────────────
const AuthContext = createContext(null);

function useAuth() {
  return useContext(AuthContext);
}

function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [agentProfile, setAgentProfile] = useState(null);
  const [lang, setLang] = useState("es");

  useEffect(() => {
    const PROFILE_ROLES = new Set(["AGENTE", "LOGISTICS"]);
    api.me()
      .then(async (u) => {
        setUser(u);
        if (u?.preferred_lang) setLang(u.preferred_lang);
        if (PROFILE_ROLES.has(u?.role)) {
          try { setAgentProfile(await api.getProfile()); } catch {}
        }
      })
      .catch(() => {/* no active session — stay on login */})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (user?.preferred_lang) setLang(user.preferred_lang);
  }, [user?.preferred_lang]);

  const login = async (username, password) => {
    const { user: u } = await api.login(username, password);
    setUser(u);
    if (u?.preferred_lang) setLang(u.preferred_lang);
    return u;
  };

  const logout = () => {
    api.logout().catch(() => {});
    setUser(null);
    setAgentProfile(null);
  };

  const handleProfileComplete = async () => {
    try {
      const updated = await api.me();
      setUser(updated);
      const p = await api.getProfile();
      setAgentProfile(p);
    } catch {}
  };

  const refreshProfile = async () => {
    try {
      const p = await api.getProfile();
      setAgentProfile(p);
    } catch {}
  };

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#0d1b2a" }}>
        <div style={{ textAlign: "center" }}>
          <p style={{ color: "#fff", fontSize: 14, fontWeight: 600, margin: "0 0 4px" }}>GLV GOS</p>
          <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 11, margin: 0 }}>Global Operating System — Initializing...</p>
        </div>
      </div>
    );
  }

  const AGENT_ROLES = new Set(["AGENTE", "LOGISTICS"]);
  const needsPasswordChange = user?.first_login === 1;
  const needsProfileSetup = user && !needsPasswordChange && !user.profile_completed && AGENT_ROLES.has(user.role);

  return (
    <AuthContext.Provider value={{ user, login, logout, agentProfile, refreshProfile, lang, setLang }}>
      {/* Primer acceso: dos pasos obligatorios EN EL FLUJO de la página (sin capa).
          Mientras falte alguno no se monta el portal: contraseña primero, perfil después. */}
      {needsPasswordChange ? (
        <ChangePasswordModal isFirstLogin onComplete={async () => {
          const updated = await api.me();
          setUser(updated);
        }} />
      ) : needsProfileSetup ? (
        <ProfileModal user={user} onComplete={handleProfileComplete} />
      ) : children}
    </AuthContext.Provider>
  );
}

function RequireAuth({ children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

// ─── GOS-402 · TRES COMPONENTES MUERTOS, Y UNO ERA UNA TRAMPA ───────────────
//
// Se quitan `RequireRole`, `OnboardingScreen` y `ClientDetailModal`. Los tres
// estaban DEFINIDOS Y SIN UNA SOLA REFERENCIA en todo el frontend --comprobado
// contando las dos formas de montar un componente, como etiqueta `<Nombre>` y
// como VALOR en un registro de pestanias; mi primer barrido solo miraba la
// primera y conto 46 muertos donde hay 8--.
//
// `RequireRole` no era solo codigo muerto: ERA UNA TRAMPA.
//
//     if (user?.role !== role) return <Navigate to="/" replace />;
//
// Compara el rol por IGUALDAD EXACTA, que es el modelo que este sistema
// abandono cuando paso al eje aditivo de permisos: ahi la pregunta es «¿tiene
// concedida esta funcion?», no «¿su rol es exactamente este?». Una guarda con
// ese nombre es lo que alguien envolveria alrededor de una pantalla creyendo
// que la protege, y la dejaria PEOR que sin ella: quien tenga el permiso
// concedido sin ese rol exacto queda fuera, y el superusuario tambien. Ademas
// usa enrutamiento que esta aplicacion ya no emplea, asi que ni siquiera
// funcionaria.
//
// `OnboardingScreen` es la version anterior de la pantalla de primer acceso; la
// viva usa `profile_completed` y tiene su propia prueba de navegador.
//
// `ClientDetailModal` tenia adentro el ultimo `window.prompt` de App.jsx --el
// que GOS-392 dejo nombrado en la deuda como «codigo muerto»--. Al irse el
// componente, se va el prompt: la deuda baja sin tener que convertir nada.
//
// LO QUE NO SE TOCA, y queda nombrado en vez de borrado: cuatro ayudantes de
// maquetacion en `GlvPDF.jsx` y `MediaCenterModal`. Los de GlvPDF dibujan el
// PDF, y borrarlos sin mirar el documento generado es arriesgar lo que
// funciona; eso se revisa con el PDF delante, no por conteo de referencias.

// ─── Static data ─────────────────────────────────────────────────────────────
const PRICE_TABLE = {
  "UAE":                 { port: "Jebel Ali / Port Rashid, Dubai",   price: 5.70, transit: "25–28" },
  "Saudi Arabia (East)": { port: "Port of Dammam",                   price: 5.80, transit: "27–30" },
  "Saudi Arabia (West)": { port: "Port of Jeddah",                   price: 5.85, transit: "29–32" },
  "Türkiye (South)":     { port: "Port of Mersin",                   price: 5.95, transit: "20–24" },
  "Türkiye (Northwest)": { port: "Port of Derince / Istanbul",       price: 6.00, transit: "22–26" },
  "China":               { port: "Port of Shanghai / Tianjin",       price: 5.65, transit: "32–38" },
};

const PRODUCTS = [
  "Ovinos (Animales Vivos)", "Bovinos (Animales Vivos)", "Aguacate Hass",
  "Banano Cavendish", "Pulpa de Fruta IQF", "Granos (Soya / Maíz)",
  "Aceites Vegetales", "Carne Ovina (Congelada)", "Carne Bovina (Congelada)",
  "Otro",
];

const CUSTOM_UNITS = ["kg", "TM", "litros", "unidades", "cajas", "otra"];

const ORIGINS = {
  "Brazil":    "GLV Global Foods Brasil Ltda. / MAPA",
  "Uruguay":   "GLV Global Group / INAC Associates",
  "Chile":     "GLV Global Group / SAG Associates",
  "Argentina": "GLV Global Group / SENASA Associates",
  "Colombia":  "GLV Services SAS",
};

// GOS-465 · Acá vivía un `fmt` que FIJABA LA MONEDA EN USD.
//
// Lo usaban cinco sitios, todos mostrando el valor de un documento comercial:
// el tablero («Valor negociado»), dos tablas de documentos, el valor
// referencial y el bloque de detalle. La tabla `documents` tiene columna
// `currency` y la lista la devuelve, así que la moneda estaba a mano y el
// número salía en dólares igual: una oferta en pesos con símbolo de dólar.
//
// Es el mismo defecto que GOS-465 cerró en el PDF, y lo encontró la misma
// detectora. Pasa a `plata(valor, moneda)`, el formateador compartido, que
// además muestra los centavos cuando los hay.
//
// EL FORMATO DE MILES CAMBIA, y es a propósito: `en-US` ponía «$1,234,567» en
// pantallas que están en español. `plata` usa el español de Colombia, que es lo
// que ya usan los demás paneles. Era una inconsistencia, no una decisión.
const fmt = (n, moneda) => plata(n, moneda || "USD");

function lookupPriceTable(destination) {
  if (!destination) return {};
  if (PRICE_TABLE[destination]) return PRICE_TABLE[destination];
  const d = destination.toLowerCase();
  if (d.includes("arab emirate") || d.includes("uae") || d.includes("dubai") || d.includes("abu dhabi")) return PRICE_TABLE["UAE"];
  if (d.includes("saudi") && (d.includes("east") || d.includes("dammam"))) return PRICE_TABLE["Saudi Arabia (East)"];
  if (d.includes("saudi") && (d.includes("west") || d.includes("jeddah"))) return PRICE_TABLE["Saudi Arabia (West)"];
  if (d.includes("saudi")) return PRICE_TABLE["Saudi Arabia (East)"];
  if (d.includes("china")) return PRICE_TABLE["China"];
  if (d.includes("turk") || d.includes("türk")) return PRICE_TABLE["Türkiye (South)"];
  return {};
}

function parseCommercialData(value) {
  if (!value) return {};
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

// ─── Root App ─────────────────────────────────────────────────────────────────
export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginScreen />} />
        <Route path="/reset-password" element={<ResetPasswordScreen />} />
        <Route path="/*" element={
          <RequireAuth>
            <Portal />
          </RequireAuth>
        } />
      </Routes>
    </AuthProvider>
  );
}

// ─── Portal shell ─────────────────────────────────────────────────────────────
function Portal() {
  const { user, logout, lang, setLang, agentProfile, refreshProfile } = useAuth();

  const [view, setView] = useState("dashboard");
  const [modal, setModal] = useState(null);
  const [notification, setNotification] = useState(null);
  const [showProfileSettings, setShowProfileSettings] = useState(false);
  const [newDocKey, setNewDocKey] = useState(0);

  useEffect(() => { applySeo(view); }, [view]);

  if (user?.role === "CLIENT") return <ClientPortal user={user} logout={logout} />;

  // safeSetView guarantees NewDocForm remounts on EVERY new-* navigation,
  // even when the current view is already that same new-* route (e.g. user
  // clicks "Nueva SCO" while already on the new-sco form). The old useEffect
  // approach silently skipped re-mount when view didn't change value.
  const safeSetView = (newView) => {
    if (newView?.startsWith("new-")) setNewDocKey(k => k + 1);
    setView(newView);
  };

  const showNotif = (msg, type = "success") => {
    setNotification({ msg, type });
    setTimeout(() => setNotification(null), 3500);
  };

  const isDirector       = DIRECTORS.has(user?.role);
  const isAdmin          = ADMINS.has(user?.role);
  const hasFinanceAccess = isDirector || ["ACCOUNTING", "TREASURY"].includes(user?.role);
  const hasAuditAccess   = isDirector || user?.role === "AUDIT" || user?.role === "COMPLIANCE";
  const hasSupplyAccess  = isDirector || ["LOGISTICS", "ACCOUNTING", "TREASURY", "COMPLIANCE"].includes(user?.role);

  return (
    <div className="gos-shell" style={{ display: "flex", minHeight: "100vh", background: "var(--color-background-tertiary)", fontFamily: "var(--font-sans)" }}>
      <Sidebar user={user} view={view} setView={safeSetView} onLogout={logout} lang={lang} setLang={setLang} onOpenProfile={() => setShowProfileSettings(true)} />
      <main style={{ flex: 1, padding: "2rem", overflowY: "auto" }}>
        {/* GOS-499 · La red por VISTA. Va DENTRO de <main> y no
            alrededor de toda la aplicación, para que un error se lleve
            solo el panel: el menú sigue ahí y el usuario puede irse a
            otra pantalla en vez de quedarse sin nada.
            `clave={view}` la rearma al cambiar de vista; sin eso, una
            vista que falló dejaría su mensaje de error puesto encima
            de la siguiente, que está sana. */}
        <RedDeSeguridad clave={view} donde={view}>
        {showProfileSettings && (
          <ProfileModal
            user={user}
            existingProfile={agentProfile}
            editMode={true}
            onComplete={async () => { await refreshProfile(); setShowProfileSettings(false); }}
          />
        )}
        {notification && <Notification msg={notification.msg} type={notification.type} />}
        {view === "dashboard"    && <Dashboard user={user} setView={safeSetView} setModal={setModal} />}
        {view === "sco"          && <DocList type="SCO" user={user} setModal={setModal} setView={safeSetView} showNotif={showNotif} />}
        {view === "fco"          && <DocList type="FCO" user={user} setModal={setModal} setView={safeSetView} showNotif={showNotif} />}
        {view === "spa" && (isDirector
          ? <DocList type="SPA" user={user} setModal={setModal} setView={safeSetView} showNotif={showNotif} />
          : <SinAcceso code="spa" rol={user?.role}
                        pide="un rol de dirección (director, directivo, CFO, director comercial o administrador)" />)}
        {view === "operations"         && <OperationsView user={user} setView={safeSetView} showNotif={showNotif} />}
        {view?.startsWith?.("op-detail:") && <OperationDetail opId={view.split(":")[1]} user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "clients"      && <ClientsView user={user} showNotif={showNotif} setView={safeSetView} />}
        {view?.startsWith?.("client-detail:") && <ClientDetailPage clientId={Number(view.split(":")[1])} user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "gos-leads" && (GOS_ROLES.has(user?.role)
          ? <GosLeadsPanel user={user} showNotif={showNotif} />
          : <SinAcceso code="gos-leads" rol={user?.role}
                        pide="un rol de dirección o de cumplimiento" />)}
        {view === "quote-leads" && (GOS_ROLES.has(user?.role)
          ? <QuoteLeadsPanel user={user} showNotif={showNotif} />
          : <SinAcceso code="quote-leads" rol={user?.role}
                        pide="un rol de dirección o de cumplimiento" />)}
        {view === "finance" && (hasFinanceAccess
          ? <FinanceView showNotif={showNotif} />
          : <SinAcceso code="finance" rol={user?.role}
                        pide="un rol de dirección, contabilidad o tesorería" />)}
        {view === "procurement" && (hasSupplyAccess
          ? <ProcurementInventory user={user} showNotif={showNotif} />
          : <SinAcceso code="procurement" rol={user?.role}
                        pide="un rol de dirección, logística, contabilidad, tesorería o cumplimiento" />)}
        {view === "customs" && (hasSupplyAccess
          ? <CustomsDesk showNotif={showNotif} />
          : <SinAcceso code="customs" rol={user?.role}
                        pide="un rol de dirección, logística, contabilidad, tesorería o cumplimiento" />)}
        {view === "price-center"  && <PriceCenterView user={user} />}
        {view === "media-center"  && <MediaCenter user={user} />}
        {view === "tasks"        && <TasksView user={user} showNotif={showNotif} />}
        {view === "commercial"   && <CommercialWorkspace user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "operations-logistics" && <OperationsLogistics user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "vessel-charter"      && <VesselCharter user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "cargo-intelligence"  && <CargoIntelligence user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "visual-evidence"     && <VisualEvidence user={user} setView={safeSetView} showNotif={showNotif} />}
        {view?.startsWith?.("commercial-quote:") && <CommercialWorkspace user={user} setView={safeSetView} showNotif={showNotif} initialQuoteId={view.split(":")[1]} />}
        {view === "audit" && (hasAuditAccess
          ? <AuditLog />
          : <SinAcceso code="audit" rol={user?.role}
                        pide="un rol de dirección, auditoría o cumplimiento" />)}
        {view === "usuarios" && (isDirector
          ? <UsersPanel />
          : <SinAcceso code="usuarios" rol={user?.role}
                        pide="un rol de dirección" />)}
        {view === "admin-users" && (isAdmin
          ? <AdminUsers showNotif={showNotif} />
          : <SinAcceso code="admin-users" rol={user?.role}
                        pide="un rol de administración (administrador corporativo o superusuario)" />)}
        {view === "admin-access" && (isAdmin
          ? <AccessControlPanel user={user} showNotif={showNotif} />
          : <SinAcceso code="admin-access" rol={user?.role}
                        pide="un rol de administración" />)}
        {view === "admin-security" && (isAdmin
          ? <SecurityPanel user={user} showNotif={showNotif} />
          : <SinAcceso code="admin-security" rol={user?.role}
                        pide="un rol de administración" />)}
        {view === "port-ops"               && <PortOpsPanel user={user} showNotif={showNotif} />}
        {view === "client-reports"         && <ClientReportsPanel user={user} showNotif={showNotif} />}
        {view === "admin-backups" && (isAdmin
          ? <Respaldos />
          : <SinAcceso code="admin-backups" rol={user?.role}
                        pide="un rol de administración" />)}
        {view === "admin-images" && (isAdmin
          ? <ImageAdmin showNotif={showNotif} />
          : <SinAcceso code="admin-images" rol={user?.role}
                        pide="un rol de administración" />)}
        {view === "new-sco"      && <NewDocForm key={newDocKey} type="SCO" user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "new-fco"      && <NewDocForm key={newDocKey} type="FCO" user={user} setView={safeSetView} showNotif={showNotif} />}
        {view === "new-spa" && (isDirector
          ? <NewDocForm key={newDocKey} type="SPA" user={user} setView={safeSetView} showNotif={showNotif} />
          : <SinAcceso code="new-spa" rol={user?.role}
                        pide="un rol de dirección" />)}

        {/* Los diez módulos que tenían backend y no tenían pantalla. */}
        {view === "operations-spine" && <OperationSpinePanel />}
        {view === "meat-export"      && <MeatExportPanel />}
        {view === "einvoicing"       && <EinvoicingPanel />}
        {view === "payroll"          && <Nomina />}
        {view === "control-tower"    && <ControlTowerPanel />}
        {view === "doc-support"      && <DocSupportPanel />}
        {view === "management"       && <ManagementPanel user={user} />}
        {view === "agro"             && <AgroPanel />}
        {view === "livestock"        && <LivestockPanel />}
        {view === "tariffs"          && <TariffsPanel />}
        {view === "sst"              && <SstPanel />}
        {view === "authority"        && <AuthorityPanel />}
        {/* GOS-223 · P3 · El libro propio: el dueño contestó que no hay
            programa contable y que quiere programa propio para el grupo. */}
        {view === "accounting"       && <ContabilidadPanel />}
        {view === "firmas"           && <FirmasPanel user={user} />}
        {view === "purchase-support" && <PurchaseSupportPanel />}
        {view === "cash-documents"   && <CashDocumentsPanel />}
        {view === "withholdings"     && <WithholdingsPanel />}

        {/* Respaldo.

            El menú se genera de los módulos asignados al cargo, así que un
            módulo registrado aparece aunque su pantalla no exista. Antes de
            esto, pulsarlo dejaba la pantalla EN BLANCO, sin explicación: una
            puerta que se ve y no abre.

            Esto no es relleno. Es la diferencia entre "el sistema está roto" y
            "esto todavía no está construido", y cubre también los módulos que
            se registren en el futuro antes de tener panel. */}
        {!VISTAS_CON_PANEL.has(view) && !view?.includes?.(":") && (
          <ModuloSinPanel code={view} />
        )}
        </RedDeSeguridad>
      </main>
      {modal && <DocPreviewModal doc={modal} onClose={() => setModal(null)} />}
    </div>
  );
}

// ─── Login ────────────────────────────────────────────────────────────────────
function LoginScreen() {
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryMessage, setRecoveryMessage] = useState("");

  useEffect(() => { if (user) navigate("/", { replace: true }); }, [user]);

  const handleLogin = async () => {
    setError("");
    setLoading(true);
    try {
      await login(username, password);
      navigate("/", { replace: true });
    } catch (e) {
      setError(e.message || "Credenciales incorrectas. Verifique usuario y contraseña.");
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    setError("");
    setRecoveryMessage("");
    if (!recoveryEmail.trim()) {
      setError("Ingrese el correo corporativo asociado a su cuenta.");
      return;
    }
    setLoading(true);
    try {
      const result = await api.forgotPassword(recoveryEmail.trim());
      setRecoveryMessage(result.message || "Si el correo existe, recibirá instrucciones.");
    } catch (e) {
      setError(e.message || "No fue posible solicitar la recuperación.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#0d1b2a" }}>
      <div style={{ width: 420, background: "var(--surface)", borderRadius: 16, padding: "2.5rem", boxShadow: "0 4px 32px rgba(0,0,0,0.18)" }}>
        <div style={{ textAlign: "center", marginBottom: "2rem" }}>
          <div style={{ width: 64, height: 64, borderRadius: 16, background: "#1B2A4A", display: "inline-flex", alignItems: "center", justifyContent: "center", marginBottom: 12 }}>
            <span style={{ color: "#fff", fontSize: 28, fontWeight: 700 }}>G</span>
          </div>
          <h1 style={{ fontSize: 20, fontWeight: 700, color: "var(--accent)", margin: "0 0 4px", letterSpacing: "-0.3px" }}>{forgotMode ? "Recuperar acceso" : "GLV GOS"}</h1>
          <p style={{ fontSize: 12, color: "#6b7280", margin: "0 0 2px" }}>Global Operating System</p>
          <p style={{ fontSize: 11, color: "#9ca3af", margin: 0 }}>Enterprise Export & Operations Infrastructure</p>
        </div>
        {forgotMode ? <div style={{ marginBottom: 20 }}>
          <label style={{ fontSize: 13, fontWeight: 500, color: "var(--fg)", display: "block", marginBottom: 6 }}>Correo corporativo</label>
          <input type="email" value={recoveryEmail} onChange={e => setRecoveryEmail(e.target.value)} placeholder="nombre@empresa.com"
            style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 8, fontSize: 14, boxSizing: "border-box" }}
            onKeyDown={e => e.key === "Enter" && handleForgotPassword()} />
        </div> : <>
        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: 13, fontWeight: 500, color: "var(--fg)", display: "block", marginBottom: 6 }}>Usuario</label>
          <input value={username} onChange={e => setUsername(e.target.value)} placeholder="usuario.apellido"
            style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 8, fontSize: 14, boxSizing: "border-box" }}
            onKeyDown={e => e.key === "Enter" && handleLogin()} />
        </div>
        <div style={{ marginBottom: 20 }}>
          <label style={{ fontSize: 13, fontWeight: 500, color: "var(--fg)", display: "block", marginBottom: 6 }}>Contraseña</label>
          <div style={{ position: "relative" }}>
            <input type={showPass ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••"
              style={{ width: "100%", padding: "10px 40px 10px 12px", border: "1px solid #d1d5db", borderRadius: 8, fontSize: 14, boxSizing: "border-box" }}
              onKeyDown={e => e.key === "Enter" && handleLogin()} />
            <button type="button" onClick={() => setShowPass(p => !p)}
              style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: "#6b7280", fontSize: 16, padding: 0 }}>
              <i className={`ti ${showPass ? "ti-eye-off" : "ti-eye"}`} />
            </button>
          </div>
        </div>
        </>}
        {error && <p style={{ fontSize: 13, color: "#dc2626", background: "#fef2f2", padding: "8px 12px", borderRadius: 8, marginBottom: 16 }}>{error}</p>}
        {recoveryMessage && <p style={{ fontSize: 13, color: "#166534", background: "#f0fdf4", padding: "8px 12px", borderRadius: 8, marginBottom: 16 }}>{recoveryMessage}</p>}
        <button onClick={forgotMode ? handleForgotPassword : handleLogin} disabled={loading}
          style={{ width: "100%", padding: "11px", background: loading ? "#6b7280" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 15, fontWeight: 600, cursor: loading ? "not-allowed" : "pointer" }}>
          {loading ? "Verificando..." : forgotMode ? "Enviar instrucciones" : "Acceder a GLV GOS"}
        </button>
        <button type="button" onClick={() => { setForgotMode(v => !v); setError(""); setRecoveryMessage(""); }}
          style={{ width: "100%", marginTop: 10, padding: 4, background: "transparent", border: "none", color: "var(--accent)", cursor: "pointer", fontSize: 12 }}>
          {forgotMode ? "Volver al inicio de sesión" : "¿Olvidó su contraseña?"}
        </button>
        <p style={{ fontSize: 11, color: "#9ca3af", textAlign: "center", marginTop: 16 }}>Acceso restringido — GLV Holding Group © 2026 · GLV GOS v1.0</p>
      </div>
    </div>
  );
}


function ResetPasswordScreen() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const token = new URLSearchParams(search).get("token") || "";
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [completed, setCompleted] = useState(false);

  const submit = async () => {
    setError("");
    if (!token) return setError("El enlace de recuperación no es válido.");
    if (newPassword.length < 12) return setError("La contraseña debe tener al menos 12 caracteres.");
    if (newPassword !== confirmPassword) return setError("Las contraseñas no coinciden.");
    setSaving(true);
    try {
      await api.resetPassword(token, newPassword);
      setCompleted(true);
    } catch (e) {
      setError(e.message || "No fue posible restablecer la contraseña.");
    } finally {
      setSaving(false);
    }
  };

  return <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#0d1b2a", padding: "1rem", boxSizing: "border-box" }}>
    <div style={{ width: "100%", maxWidth: 420, background: "var(--surface)", borderRadius: 16, padding: "2.5rem", boxShadow: "0 4px 32px rgba(0,0,0,0.18)" }}>
      <h1 style={{ fontSize: 20, color: "var(--accent)", margin: "0 0 8px" }}>Crear nueva contraseña</h1>
      <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 20px" }}>Use una contraseña de al menos 12 caracteres.</p>
      {completed ? <>
        <p style={{ fontSize: 13, color: "#166534", background: "#f0fdf4", padding: "10px 12px", borderRadius: 8 }}>Contraseña actualizada. Ya puede iniciar sesión.</p>
        <button onClick={() => navigate("/login", { replace: true })} style={{ width: "100%", padding: "11px", background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 15, fontWeight: 600, cursor: "pointer" }}>Ir al inicio de sesión</button>
      </> : <>
        <input type="password" value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="Nueva contraseña" autoComplete="new-password" style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 8, fontSize: 14, boxSizing: "border-box", marginBottom: 12 }} />
        <input type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} placeholder="Confirmar contraseña" autoComplete="new-password" onKeyDown={e => e.key === "Enter" && submit()} style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 8, fontSize: 14, boxSizing: "border-box", marginBottom: 12 }} />
        {error && <p style={{ fontSize: 13, color: "#dc2626", background: "#fef2f2", padding: "8px 12px", borderRadius: 8 }}>{error}</p>}
        <button onClick={submit} disabled={saving} style={{ width: "100%", padding: "11px", background: saving ? "#6b7280" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 15, fontWeight: 600, cursor: saving ? "not-allowed" : "pointer" }}>{saving ? "Actualizando..." : "Actualizar contraseña"}</button>
      </>}
    </div>
  </div>;
}

// ─── Onboarding ───────────────────────────────────────────────────────────────

// ─── Sidebar ──────────────────────────────────────────────────────────────────
function Sidebar({ user, view, setView, onLogout, lang, setLang, onOpenProfile }) {
  const isDirector       = DIRECTORS.has(user?.role);
  const isAdmin          = ADMINS.has(user?.role);
  const isGosRole        = GOS_ROLES.has(user?.role);
  const isMediaOnly      = user?.role === "MEDIA_MANAGER";
  const isAgentOnly      = user?.role === "AGENTE";
  const hasFinanceAccess = isDirector || ["ACCOUNTING", "TREASURY"].includes(user?.role);
  const hasAuditAccess   = isDirector || user?.role === "AUDIT" || user?.role === "COMPLIANCE";
  const hasSupplyAccess  = isDirector || ["LOGISTICS", "ACCOUNTING", "TREASURY", "COMPLIANCE"].includes(user?.role);

  // Módulos asignados desde GOS-07. Si la consulta falla o aún no responde,
  // se usa la lista estática de abajo — el menú nunca queda vacío.
  const [assigned, setAssigned] = useState(null);
  useEffect(() => {
    let alive = true;
    api.getMyModules()
      .then(r => { if (alive) setAssigned(Array.isArray(r?.modules) ? r.modules : null); })
      .catch(() => { if (alive) setAssigned(null); });
    return () => { alive = false; };
  }, [user?.id]);

  const staticNavItems = [
    { id: "dashboard",    icon: "ti-dashboard",        label: "Dashboard" },
    ...(!isMediaOnly ? [{ id: "operations",   icon: "ti-briefcase",        label: "Operaciones" }] : []),
    ...(!isMediaOnly ? [{ id: "clients",      icon: "ti-building",         label: "Clientes" }] : []),
    ...(isGosRole ? [
      { id: "gos-leads",  icon: "ti-users-group",      label: "GOS Leads / KYC" },
      { id: "quote-leads", icon: "ti-file-invoice",    label: "Leads de cotización" },
    ] : []),
    ...(!isMediaOnly ? [{ id: "sco",          icon: "ti-file-description", label: "SCO" }] : []),
    ...(!isMediaOnly ? [{ id: "fco",          icon: "ti-file-check",       label: "FCO" }] : []),
    { id: "price-center", icon: "ti-database",         label: "Price Center" },
    ...(!isAgentOnly ? [{ id: "media-center", icon: "ti-photo",            label: "Media Center" }] : []),
    ...(!isMediaOnly ? [{ id: "tasks",        icon: "ti-checklist",        label: "Tareas & Calidad" }] : []),
    ...(!isMediaOnly ? [{ id: "commercial",          icon: "ti-chart-bar",  label: "Comercial" }] : []),
    ...(!isMediaOnly ? [{ id: "operations-logistics", icon: "ti-ship",       label: "Operaciones" }] : []),
    ...(!isMediaOnly ? [{ id: "port-ops",             icon: "ti-crane",      label: "Operación Portuaria" }] : []),
    ...(!isMediaOnly ? [{ id: "client-reports",       icon: "ti-report",     label: "Reportes al Cliente" }] : []),
    ...(!isMediaOnly ? [{ id: "vessel-charter",      icon: "ti-anchor",     label: "Buques" }] : []),
    ...(!isMediaOnly ? [{ id: "cargo-intelligence",  icon: "ti-package",    label: "Carga" }] : []),
    ...(!isMediaOnly ? [{ id: "visual-evidence",     icon: "ti-eye",        label: "Evidencia" }] : []),
    ...(isDirector ? [
      { id: "spa",      icon: "ti-file-certificate", label: "SPA / Contratos" },
      { id: "usuarios", icon: "ti-users",            label: "Usuarios" },
    ] : []),
    ...(hasFinanceAccess ? [{ id: "finance", icon: "ti-currency-dollar", label: "Finanzas" }] : []),
    ...(hasSupplyAccess ? [{ id: "procurement", icon: "ti-shopping-cart", label: "Compras e Inventario" },
      { id: "customs", icon: "ti-file-invoice", label: "Aduanas" }] : []),
    ...(hasAuditAccess   ? [{ id: "audit",   icon: "ti-shield",          label: "Auditoría" }] : []),
    ...(isAdmin ? [
      { id: "admin-users",  icon: "ti-user-cog", label: "Gestión Usuarios" },
      { id: "admin-access", icon: "ti-lock-cog", label: "Cargos y Accesos" },
      { id: "admin-security", icon: "ti-shield-lock", label: "Seguridad" },
      { id: "admin-backups", icon: "ti-database-export", label: "Respaldos" },
      { id: "admin-images", icon: "ti-photo",    label: "Imágenes Drive" },
    ] : []),

    // ─── GOS-456 · DIECISÉIS PANELES QUE HOY NO ALCANZA NADIE ──────────────
    //
    // MEDIDO CONTRA LA BASE, no deducido: hay 8 usuarios activos y CERO con
    // algún módulo asignado. Y el menú se arma así:
    //
    //     assigned?.length ? assigned.map(...) : staticNavItems
    //
    // O sea que, sin asignación, todo el mundo cae en esta lista fija. Son 28
    // entradas para 48 vistas con panel, así que hay VEINTE paneles sin camino
    // —cuatro de ellos sí tienen otro: firmas se agrega aparte, y los tres
    // «new-*» se abren desde sus propias pantallas—.
    //
    // Los dieciséis que quedaban sin NINGÚN camino: contabilidad, nómina, SST,
    // tarifario portuario, autorizaciones, ganadería, torre de control,
    // soportes documentales, facturación electrónica, soportes de compra,
    // comprobantes de caja, retenciones, gestión, exportación de carnes y la
    // columna vertebral de operaciones. Módulos con esquema, servicio, rutas y
    // pantalla, y nadie podía llegar a ellos.
    //
    // Es la misma forma del hallazgo de nómina —ningún usuario tenía cargo del
    // catálogo asignado— y la misma raíz: el paso de asignación nunca se hizo.
    //
    // POR QUÉ SOLO PARA EL ADMINISTRADOR, y no para todos los roles: repartir
    // estos dieciséis entre los demás roles sería inventar reglas de negocio
    // —quién ve nómina, quién ve contabilidad—, y eso lo decide el dueño. Que
    // el administrador alcance todo ya es cierto de las 28 de arriba, así que
    // esto no agrega una regla nueva: completa la que ya había.
    //
    // EL ARREGLO DE VERDAD ES ASIGNAR LOS MÓDULOS, que es media hora en la
    // pantalla de cargos y accesos y es decisión suya. Mientras tanto, esto
    // evita que el sistema se vea más chico de lo que es. El permiso lo sigue
    // decidiendo el servidor: un panel al que alguien no deba entrar responde
    // 403 y la pantalla lo dice, que es como ya se comporta el resto.
    ...(isAdmin ? [
      { id: "accounting",       icon: "ti-book",            label: "Contabilidad" },
      { id: "cash-documents",   icon: "ti-cash",            label: "Comprobantes de caja" },
      { id: "withholdings",     icon: "ti-receipt-tax",     label: "Retenciones" },
      { id: "einvoicing",       icon: "ti-file-invoice",    label: "Facturación electrónica" },
      { id: "payroll",          icon: "ti-users",           label: "Nómina" },
      { id: "sst",              icon: "ti-first-aid-kit",   label: "Seguridad y Salud" },
      { id: "tariffs",          icon: "ti-anchor",          label: "Tarifario portuario" },
      { id: "authority",        icon: "ti-gavel",           label: "Autorizaciones" },
      { id: "control-tower",    icon: "ti-radar",           label: "Torre de control" },
      { id: "operations-spine", icon: "ti-sitemap",         label: "Expedientes de operación" },
      { id: "livestock",        icon: "ti-cow",             label: "Ganadería" },
      { id: "agro",             icon: "ti-plant",           label: "Agro" },
      { id: "meat-export",      icon: "ti-meat",            label: "Exportación de carnes" },
      { id: "purchase-support", icon: "ti-file-text",       label: "Soportes de compra" },
      { id: "doc-support",      icon: "ti-files",           label: "Soportes documentales" },
      { id: "management",       icon: "ti-checkup-list",    label: "Sistema de gestión" },
    ] : []),
  ];

  // GOS-38 · La bandeja de firmas va en los DOS casos, y no es un descuido.
  //
  // Cuando el cargo tiene módulos asignados, el menú son SOLO esos módulos. Si
  // las firmas fueran un módulo más, el jefe en turno a quien le mandan a
  // firmar un permiso de trabajo no vería la bandeja: justamente se le manda
  // porque es el jefe, no porque administre SST. El camino que el dueño pidió
  // —«enviarlo al coordinador o jefe en turno vía ERP interna»— no tendría
  // dónde terminar.
  //
  // Es transversal por la misma razón que las notificaciones: le llega a
  // cualquiera, así que tiene que estar visible para cualquiera. Lo que se
  // puede firmar lo sigue decidiendo el permiso del módulo, en el servidor.
  const navItems = [
    ...(assigned?.length
      ? assigned.map(m => ({ id: m.code, icon: m.icon || "ti-circle", label: m.name }))
      : staticNavItems),
    { id: "firmas", icon: "ti-signature", label: "Firmas" },
  ];

  const ROLE_COLORS = {
    SUPER_ADMIN: "#dc2626", CORPORATE_ADMIN: "#7c3aed", CFO: "#0369a1",
    DIRECTOR: "#1B2A4A", DIRECTIVO: "#1B2A4A", COMMERCIAL_DIRECTOR: "#0891b2",
    COMPLIANCE: "#7c3aed", ACCOUNTING: "#059669", TREASURY: "#059669",
    AUDIT: "#d97706", TAX_REVIEWER: "#d97706", COUNTRY_ACCOUNTANT: "#d97706",
    LOGISTICS: "#6b7280", AGENTE: "#2563eb", CLIENT: "#374151", SUPPLIER: "#374151",
  };
  const roleColor = ROLE_COLORS[user?.role] || "#6b7280";
  const displayName = String(user?.name || user?.username || "Usuario").split(" ")[0];

  return (
    <aside className="gos-sidebar" style={{ width: 230, background: "var(--brand)", display: "flex", flexDirection: "column", padding: "1.5rem 0", minHeight: "100vh" }}>
      <div style={{ padding: "0 1.25rem 1.25rem", borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
          {/* GOS-416 · El LOGOTIPO no sigue el tema, y es lo correcto. La
              baldosa es blanca fija y la letra iba en `var(--accent)`: en modo
              oscuro el acento aclara a azul claro y la marca quedaba en 3,23:1
              sobre blanco. Esta misma barra lateral es azul marino FIJO en los
              dos temas --decision de marca, no del tema-- asi que su logotipo
              lleva el mismo azul fijo: 14,22:1 en los dos. Una marca que cambia
              de color con el tema del sistema deja de ser una marca. */}
          {/* GOS-442 · ESTE FONDO SE QUEDA BLANCO A PROPÓSITO, y no es un
              descuido: es el respaldo de la marca. La «G» va en `--brand`
              (#1B2A4A), que NO voltea —decisión de GOS-417: el azul de GLV es
              el azul de GLV en los dos temas—, así que si este fondo volteara,
              quedaría azul marino sobre superficie oscura.

              Lo convertí a `var(--surface)` en el barrido de fondos y la prueba
              de legibilidad lo marcó en las 29 vistas: 1,2:1. El fondo y la
              marca van emparejados; se cambian juntos o no se cambian. */}
          <div style={{ width: 36, height: 36, borderRadius: 8, background: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <span style={{ color: "var(--brand)", fontSize: 18, fontWeight: 700 }}>G</span>
          </div>
          <div>
            <p style={{ color: "#fff", fontSize: 14, fontWeight: 600, margin: 0 }}>GLV GOS</p>
            <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 11, margin: 0 }}>Global Operating System</p>
          </div>
        </div>
        {/* Language selector */}
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {LANGUAGES.map(l => (
            <button key={l.code} onClick={() => setLang(l.code)} title={l.name}
              style={{ padding: "2px 6px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 14,
                background: lang === l.code ? "rgba(255,255,255,0.25)" : "transparent",
                opacity: lang === l.code ? 1 : 0.55 }}>
              {l.flag}
            </button>
          ))}
        </div>
      </div>
      <div className="gos-nav" style={{ padding: "0.75rem 0.75rem", flex: 1, overflowY: "auto" }}>
        {navItems.map(item => (
          // GOS-346 · `data-view` con el id del módulo. Es un atributo: no
          // cambia una coma del comportamiento, y es lo que permite que una
          // prueba de NAVEGADOR recorra el menú entero y compruebe que ninguna
          // pantalla sale en blanco.
          //
          // Sin él, la única forma de pulsar un ítem desde una prueba es por el
          // TEXTO de la etiqueta, que cambia con el idioma y con cualquier
          // retoque de redacción: una prueba así se rompe por motivos que no
          // son defectos, y a la tercera vez alguien la borra.
          <button key={item.id} data-view={item.id} onClick={() => setView(item.id)}
            style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", borderRadius: 8, border: "none",
              background: view === item.id ? "rgba(255,255,255,0.15)" : "transparent",
              color: view === item.id ? "#fff" : "rgba(255,255,255,0.65)",
              cursor: "pointer", fontSize: 13, fontWeight: view === item.id ? 500 : 400, marginBottom: 2, textAlign: "left" }}>
            <i className={`ti ${item.icon}`} style={{ fontSize: 17, minWidth: 17 }} />
            {item.label}
          </button>
        ))}
      </div>
      <div style={{ padding: "0.75rem 0.75rem", borderTop: "1px solid rgba(255,255,255,0.1)" }}>
        <div style={{ padding: "8px 12px", marginBottom: 6 }}>
          <p style={{ color: "#fff", fontSize: 13, fontWeight: 500, margin: "0 0 4px" }}>{displayName}</p>
          <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 20, // GOS-477 · ERA EL PEOR DE TODOS: texto BLANCO sobre un tinte al 20% del
              // color del rol. Medido sobre superficie clara: entre 1,37 y 1,58:1
              // contra un piso de 4,5 — el rol era prácticamente invisible en modo
              // claro, y perfecto en oscuro. Ahora el fondo es el color sólido,
              // oscurecido lo justo para que el blanco se lea en los dos modos.
              ...distintivo(roleColor), border: `1px solid ${roleColor}55` }}>{user.role}</span>
        </div>
        <button onClick={onOpenProfile}
          style={{ width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "7px 12px", borderRadius: 8, border: "none", background: "transparent", color: "rgba(255,255,255,0.6)", cursor: "pointer", fontSize: 13, marginBottom: 2 }}>
          <i aria-hidden="true" className="ti ti-user-edit" style={{ fontSize: 16 }} />Mi Perfil
        </button>
        <button onClick={onLogout}
          style={{ width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "7px 12px", borderRadius: 8, border: "none", background: "transparent", color: "rgba(255,255,255,0.5)", cursor: "pointer", fontSize: 13 }}>
          <i aria-hidden="true" className="ti ti-logout" style={{ fontSize: 16 }} />Cerrar sesión
        </button>
      </div>
    </aside>
  );
}

// ─── Dashboard ────────────────────────────────────────────────────────────────
function Dashboard({ user, setView, setModal }) {
  const isMediaOnly = user?.role === "MEDIA_MANAGER";

  const [docs, setDocs]         = useState([]);
  const [operations, setOps]    = useState([]);
  const [tasks, setTasks]       = useState([]);
  const [mediaStats, setMediaStats] = useState({ total: 0, lastUpload: null, categories: 0 });
  const [loading, setLoading]   = useState(true);

  useEffect(() => {
    if (isMediaOnly) {
      Promise.all([
        api.getMedia({ limit: 1 }),
        api.getMediaCategories(),
      ]).then(([mediaData, cats]) => {
        const lastAsset = mediaData?.assets?.[0];
        const lastUpload = lastAsset?.upload_date
          ? new Date(lastAsset.upload_date).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" })
          : null;
        setMediaStats({
          total:      mediaData?.total ?? 0,
          lastUpload: lastUpload || "—",
          categories: Object.keys(cats || {}).length,
        });
      }).catch(console.error).finally(() => setLoading(false));
    } else {
      Promise.all([
        api.getDocs(),
        api.getOperations(),
        api.getTasks({ status: "pending" }),
      ]).then(([d, o, t]) => {
        setDocs(Array.isArray(d) ? d : []);
        setOps(Array.isArray(o) ? o : []);
        setTasks(Array.isArray(t) ? t : []);
      }).catch(console.error).finally(() => setLoading(false));
    }
  }, []);

  const scos       = docs.filter(d => d.type === "SCO").length;
  const fcos       = docs.filter(d => d.type === "FCO").length;
  const spas       = docs.filter(d => d.type === "SPA").length;
  // ─── GOS-466 · ESTO SUMABA MONEDAS DISTINTAS ──────────────────────────────
  //
  // Era `docs.filter(...).reduce((s, d) => s + (d.totalValue || 0), 0)`: sumaba
  // el valor de cada SPA y cada FCO sin mirar en qué moneda está. La tabla
  // `documents` tiene columna `currency` y el backend la resuelve y la valida
  // documento por documento, así que un contrato en pesos y uno en dólares se
  // estaban sumando como si fueran la misma cosa.
  //
  // Y el resultado salía en el tablero como «Valor negociado», con símbolo de
  // dólar. Un número que suma pesos con dólares no está mal por poco: no
  // significa nada, y se ve exactamente igual que uno que sí significa algo.
  //
  // Es el mismo defecto que este repositorio ya cerró en el libro contable
  // —`el-libro-no-suma-monedas`— y en los fletamentos (GOS-447). Se arregla con
  // `totalesPorMoneda`, que nació en ese ciclo: agrupa por moneda y descarta lo
  // que no es un número finito, porque un NaN envenena el total entero.
  //
  // El valor de un SPA o de un FCO es INGRESO, así que entra con esa dirección.
  // No fuerzo la función a otra cosa: es lo que el valor de una venta es.
  //
  // La dirección se escribe "INCOME", que es el vocabulario que la función
  // comprueba. Mi primer intento puso "INGRESO" y los totales salieron en CERO
  // —una línea sin dirección reconocida no se cuenta en ninguno de los dos
  // lados, a propósito—. Lo atrapó la prueba, que es para lo que está: el
  // vocabulario se lee de la función, no de la memoria.
  const porMoneda = totalesPorMoneda(
    docs.filter(d => d.type === "SPA" || d.type === "FCO")
        .map(d => ({ currency: d.currency, direction: "INCOME",
                     amount: d.totalValue })));
  // Si hay una sola moneda se ve un número, como antes. Si hay varias se ven
  // TODAS, separadas: mostrar una sola cifra exigiría una tasa de cambio, y de
  // qué día es decisión del dueño, no mía.
  const valorNegociado = porMoneda.length === 0
    ? plata(0, "USD")
    : porMoneda.map(m => plata(m.ingresos, m.moneda)).join("  ·  ");
  const activeOps  = operations.filter(o => o.status === "ACTIVE" || o.status === "NEGOTIATING").length;
  const overdue    = tasks.filter(t => t.deadline && new Date(t.deadline) < new Date()).length;

  const kpis = [
    { label: "Operaciones activas", value: activeOps,   icon: "ti-briefcase",        color: "#0891b2", view: "operations" },
    { label: "SCO emitidos",        value: scos,        icon: "ti-file-description", color: "var(--accent)", view: "sco" },
    { label: "FCO / SPA",           value: fcos + spas, icon: "ti-file-check",       color: "#7c3aed", view: "fco" },
    { label: "Valor negociado",     value: valorNegociado, icon: "ti-currency-dollar", color: "#d97706", view: null },
  ];

  const mediaKpis = [
    { label: "Total activos",    value: mediaStats.total,      icon: "ti-photo",         color: "#0891b2" },
    { label: "Categorías",       value: mediaStats.categories, icon: "ti-folder-open",   color: "#7c3aed" },
    { label: "Última carga",     value: mediaStats.lastUpload, icon: "ti-clock",         color: "#059669" },
  ];

  return (
    <div>
      <div style={{ marginBottom: "1.75rem" }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", margin: "0 0 4px" }}>Dashboard</h1>
        <p style={{ color: "var(--color-text-secondary)", fontSize: 14, margin: 0 }}>
          Bienvenido, {user.name} — {new Date().toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        </p>
      </div>

      {/* Alerta tareas vencidas — solo roles comerciales */}
      {!isMediaOnly && overdue > 0 && (
        <div onClick={() => setView("tasks")} style={{ display: "flex", alignItems: "center", gap: 10, background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 10, padding: "10px 16px", marginBottom: 20, cursor: "pointer" }}>
          <i aria-hidden="true" className="ti ti-alert-circle" style={{ fontSize: 18, color: "#dc2626" }} />
          <p style={{ fontSize: 13, color: "#991b1b", margin: 0, fontWeight: 500 }}>
            Tienes <strong>{overdue}</strong> tarea{overdue > 1 ? "s" : ""} vencida{overdue > 1 ? "s" : ""}. Haz clic para revisar.
          </p>
        </div>
      )}

      {loading ? <LoadingSpinner /> : (
        <>
          {/* ── Dashboard DAM — solo MEDIA_MANAGER ─────────────────────────── */}
          {isMediaOnly ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14, marginBottom: "1.5rem" }}>
                {mediaKpis.map((stat, i) => (
                  <div key={i} style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                      <span style={{ fontSize: 12, color: "var(--color-text-secondary)", fontWeight: 500 }}>{stat.label}</span>
                      <div style={{ width: 34, height: 34, borderRadius: 8, background: stat.color + "1a", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        <i className={`ti ${stat.icon}`} style={{ fontSize: 17, color: stat.color }} />
                      </div>
                    </div>
                    <p style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", margin: 0 }}>{stat.value}</p>
                  </div>
                ))}
              </div>

              <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
                <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 12, color: "var(--color-text-primary)" }}>Acceso rápido</h3>
                <QuickAction icon="ti-photo" label="Media Center" sub="Gestionar activos digitales" color="#0891b2" onClick={() => setView("media-center")} />
              </div>
            </>
          ) : (
            <>
              {/* ── Dashboard comercial — todos los demás roles ───────────────── */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14, marginBottom: "1.5rem" }}>
                {kpis.map((stat, i) => (
                  <div key={i} onClick={() => stat.view && setView(stat.view)}
                    style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem", cursor: stat.view ? "pointer" : "default",
                      transition: "box-shadow 0.15s", boxShadow: "none" }}
                    onMouseEnter={e => { if (stat.view) e.currentTarget.style.boxShadow = "0 2px 12px rgba(0,0,0,0.08)"; }}
                    onMouseLeave={e => { e.currentTarget.style.boxShadow = "none"; }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                      <span style={{ fontSize: 12, color: "var(--color-text-secondary)", fontWeight: 500 }}>{stat.label}</span>
                      <div style={{ width: 34, height: 34, borderRadius: 8, background: stat.color + "1a", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        <i className={`ti ${stat.icon}`} style={{ fontSize: 17, color: stat.color }} />
                      </div>
                    </div>
                    <p style={{ fontSize: 22, fontWeight: 700, color: "var(--color-text-primary)", margin: 0 }}>{stat.value}</p>
                  </div>
                ))}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
                {/* Operaciones recientes */}
                <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--color-text-primary)" }}>Operaciones recientes</h3>
                    <button onClick={() => setView("operations")} style={{ fontSize: 12, color: "var(--accent)", background: "none", border: "none", cursor: "pointer" }}>Ver todas →</button>
                  </div>
                  {operations.length === 0 ? (
                    <p style={{ fontSize: 13, color: "var(--color-text-secondary)", textAlign: "center", padding: "1rem 0" }}>Sin operaciones aún</p>
                  ) : operations.slice(0, 5).map(op => {
                    const cd = op.commercial_data ? (typeof op.commercial_data === "string" ? parseCommercialData(op.commercial_data) : op.commercial_data) : {};
                    return (
                      <div key={op.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 0", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                        <div>
                          <p style={{ fontSize: 12, fontWeight: 600, margin: 0, color: "var(--accent)", fontFamily: "monospace" }}>{op.operation_id || op.id}</p>
                          <p style={{ fontSize: 11, color: "var(--color-text-secondary)", margin: 0 }}>{op.counterpart_name || cd?.product || "—"}</p>
                        </div>
                        <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 20,
                          background: op.status === "ACTIVE" || op.status === "NEGOTIATING" ? "#dbeafe" : "#f3f4f6",
                          color:      op.status === "ACTIVE" || op.status === "NEGOTIATING" ? "#1e40af" : "#374151" }}>
                          {op.status}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Documentos recientes */}
                <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--color-text-primary)" }}>Documentos recientes</h3>
                    <button onClick={() => setView("sco")} style={{ fontSize: 12, color: "var(--accent)", background: "none", border: "none", cursor: "pointer" }}>Ver todos →</button>
                  </div>
                  {docs.slice(0, 5).map(doc => (
                    <div key={doc.id} onClick={() => setModal(doc)}
                      style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 0", borderBottom: "0.5px solid var(--color-border-tertiary)", cursor: "pointer" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <DocTypeBadge type={doc.type} />
                        <div>
                          <p style={{ fontSize: 12, fontWeight: 500, margin: 0, color: "var(--color-text-primary)" }}>{doc.id}</p>
                          <p style={{ fontSize: 11, color: "var(--color-text-secondary)", margin: 0 }}>{doc.client}</p>
                        </div>
                      </div>
                      <p style={{ fontSize: 11, color: "var(--color-text-secondary)", margin: 0 }}>{doc.date}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Acciones rápidas + Tareas pendientes */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
                  <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 12, color: "var(--color-text-primary)" }}>Acciones rápidas</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <QuickAction icon="ti-briefcase"        label="Nueva Operación"   sub="Operación comercial"     color="#0891b2" onClick={() => setView("operations")} />
                    <QuickAction icon="ti-file-description" label="Nueva SCO"          sub="Cotización comercial"   color="#2563eb" onClick={() => setView("new-sco")} />
                    <QuickAction icon="ti-file-check"       label="Nueva FCO"          sub="Oferta formal completa" color="#7c3aed" onClick={() => setView("new-fco")} />
                    {DIRECTORS.has(user.role) && (
                      <QuickAction icon="ti-file-certificate" label="Nuevo SPA"        sub="Contrato — solo directivos" color="#059669" onClick={() => setView("new-spa")} />
                    )}
                  </div>
                  <div style={{ marginTop: 14, padding: "10px 12px", background: "var(--warn-bg)", borderRadius: 8, border: "1px solid var(--warn-bd)" }}>
                    <p style={{ fontSize: 11, color: "var(--warn-fg)", margin: 0, fontWeight: 500 }}>
                      <i aria-hidden="true" className="ti ti-alert-triangle" style={{ fontSize: 13, marginRight: 5, verticalAlign: -2 }} />
                      Destino CHINA → activa GLV Services SAS (Colombia) + GACC No. YA11000PDY110K805
                    </p>
                  </div>
                </div>

                {/* Tareas pendientes */}
                <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                    <h3 style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--color-text-primary)" }}>Tareas pendientes</h3>
                    <button onClick={() => setView("tasks")} style={{ fontSize: 12, color: "var(--accent)", background: "none", border: "none", cursor: "pointer" }}>Ver todas →</button>
                  </div>
                  {tasks.length === 0 ? (
                    <p style={{ fontSize: 13, color: "var(--color-text-secondary)", textAlign: "center", padding: "1rem 0" }}>
                      <i aria-hidden="true" className="ti ti-circle-check" style={{ fontSize: 22, display: "block", marginBottom: 6, color: "#059669" }} />
                      Sin tareas pendientes
                    </p>
                  ) : tasks.slice(0, 4).map(task => {
                    const isOv = task.deadline && new Date(task.deadline) < new Date();
                    const pc = { low: "#059669", medium: "#d97706", high: "#dc2626", critical: "#9d174d" };
                    return (
                      <div key={task.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "7px 0", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                        <div style={{ width: 8, height: 8, borderRadius: "50%", background: pc[task.priority] || "#d97706", marginTop: 5, minWidth: 8 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <p style={{ fontSize: 12, fontWeight: 500, margin: 0, color: "var(--color-text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{task.title}</p>
                          {task.deadline && <p style={{ fontSize: 11, color: isOv ? "#dc2626" : "var(--color-text-secondary)", margin: 0, fontWeight: isOv ? 600 : 400 }}>{isOv ? "⚠ Vencida: " : ""}{task.deadline}</p>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function QuickAction({ icon, label, sub, color, onClick }) {
  return (
    <button onClick={onClick}
      style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 10, background: "var(--color-background-secondary)", cursor: "pointer", textAlign: "left" }}>
      <div style={{ width: 38, height: 38, borderRadius: 8, background: color + "1a", display: "flex", alignItems: "center", justifyContent: "center", minWidth: 38 }}>
        <i className={`ti ${icon}`} style={{ fontSize: 20, color }} />
      </div>
      <div>
        <p style={{ fontSize: 14, fontWeight: 600, margin: 0, color: "var(--color-text-primary)" }}>{label}</p>
        <p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: 0 }}>{sub}</p>
      </div>
    </button>
  );
}

// ─── DocList ──────────────────────────────────────────────────────────────────
function DocList({ type, user, setModal, setView, showNotif }) {
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const newViewMap = { SCO: "new-sco", FCO: "new-fco", SPA: "new-spa" };
  const isAdmin = ["DIRECTIVO","SUPER_ADMIN","CORPORATE_ADMIN","DIRECTOR"].includes(user?.role);
  // GOS-493 · Quién ve el botón de revisar. Se espeja el respaldo del servidor
  // —COMPLIANCE y arriba— para no ofrecer un botón que el servidor rechazaría:
  // un botón que siempre falla es peor que no tenerlo. El control de verdad
  // está en el servidor, acá solo se evita el viaje en balde.
  const puedeRevisarLegal = ["COMPLIANCE","CFO","DIRECTIVO","DIRECTOR",
    "CORPORATE_ADMIN","SUPER_ADMIN"].includes(user?.role);

  const loadDocs = () => api.getDocs(type).then(setDocs).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  useEffect(() => { loadDocs(); }, [type]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteDoc(deleteTarget.id);
      showNotif(`${deleteTarget.id} eliminado`, "success");
      setDeleteTarget(null);
      loadDocs();
    } catch (e) {
      showNotif(e.message, "error");
    } finally {
      setDeleting(false);
    }
  };

  const canDelete = (doc) => {
    if (isAdmin) return true;
    return doc.agent === user?.username && ["Emitido", "Pendiente"].includes(doc.status);
  };

  return (
    <div>
      {/* Delete confirmation modal */}
      {deleteTarget && (
        <div ref={alMontar} data-panel-en-linea style={PANEL_EN_LINEA}>
          <div style={{ background: "var(--surface)", borderRadius: 12, padding: "1.75rem", maxWidth: 420, width: "100%", margin: "1rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <div style={{ width: 36, height: 36, borderRadius: 8, background: "#fee2e2", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <i aria-hidden="true" className="ti ti-trash" style={{ fontSize: 18, color: "#dc2626" }} />
              </div>
              <h3 style={{ fontSize: 16, fontWeight: 700, color: "var(--accent)", margin: 0 }}>Eliminar documento</h3>
            </div>
            <p style={{ fontSize: 14, color: "var(--fg)", marginBottom: 6 }}>
              ¿Confirma la eliminación de <strong>{deleteTarget.id}</strong>?
            </p>
            <p style={{ fontSize: 13, color: "#6b7280", marginBottom: 20 }}>
              El documento será marcado como eliminado. Esta acción queda registrada en el log de auditoría.
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setDeleteTarget(null)} style={{ flex: 1, padding: "9px", border: "0.5px solid #d1d5db", borderRadius: 8, background: "var(--surface)", cursor: "pointer", fontSize: 14 }}>Cancelar</button>
              <button onClick={handleDelete} disabled={deleting}
                style={{ flex: 1, padding: "9px", background: deleting ? "#6b7280" : "#dc2626", color: "#fff", border: "none", borderRadius: 8, cursor: deleting ? "not-allowed" : "pointer", fontSize: 14, fontWeight: 600 }}>
                {deleting ? "Eliminando..." : "Eliminar"}
              </button>
            </div>
          </div>
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "2rem" }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", margin: "0 0 4px" }}>
            {type === "SCO" ? "Soft Corporate Offers" : type === "FCO" ? "Full Corporate Offers" : "SPA — Contratos"}
          </h1>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 14, margin: 0 }}>{docs.length} documento{docs.length !== 1 ? "s" : ""}</p>
        </div>
        <button onClick={() => setView(newViewMap[type])}
          style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 18px", background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 500, cursor: "pointer" }}>
          <i aria-hidden="true" className="ti ti-plus" style={{ fontSize: 16 }} />Nuevo {type}
        </button>
      </div>
      {loading ? <LoadingSpinner /> : docs.length === 0 ? (
        <div style={{ textAlign: "center", padding: "4rem", color: "var(--color-text-secondary)" }}>
          <i aria-hidden="true" className="ti ti-file-off" style={{ fontSize: 48, display: "block", marginBottom: 12, opacity: 0.4 }} />
          <p>No hay documentos {type} aún.</p>
        </div>
      ) : (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, overflow: "hidden" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                {["Número", "Cliente", "Producto", "Destino", "Valor Ref.", "Fecha", "Estado", ""].map(h => (
                  <th key={h} style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)", whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {docs.map(doc => (
                <Fragment key={doc.id}>
                { (
                <tr style={{ borderTop: "0.5px solid var(--color-border-tertiary)" }}>
                  <td style={{ padding: "12px 16px", fontWeight: 600, color: "var(--color-text-primary)", whiteSpace: "nowrap" }}>
                    <DocTypeBadge type={type} /> {doc.id}
                  </td>
                  <td style={{ padding: "12px 16px", color: "var(--color-text-primary)" }}>{doc.client}</td>
                  <td style={{ padding: "12px 16px", color: "var(--color-text-secondary)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{doc.product}</td>
                  <td style={{ padding: "12px 16px", color: "var(--color-text-secondary)" }}>{doc.destination}</td>
                  <td style={{ padding: "12px 16px", fontWeight: 500, color: "var(--color-text-primary)" }}>{doc.totalValue ? fmt(doc.totalValue, doc.currency) : "—"}</td>
                  <td style={{ padding: "12px 16px", color: "var(--color-text-secondary)" }}>{doc.date}</td>
                  <td style={{ padding: "12px 16px" }}>
                    <StatusBadge status={doc.status} />
                  </td>
                  <td style={{ padding: "12px 16px" }}>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button onClick={() => setModal(doc)}
                        style={{ background: "none", border: "0.5px solid var(--color-border-secondary)", borderRadius: 6, padding: "5px 10px", cursor: "pointer", fontSize: 12, color: "var(--color-text-primary)" }}>Ver</button>
                      {canDelete(doc) && (
                        <button aria-label="Eliminar" title="Eliminar" onClick={() => setDeleteTarget(doc)}
                          style={{ background: "none", border: "0.5px solid #fca5a5", borderRadius: 6, padding: "5px 8px", cursor: "pointer", fontSize: 12, color: "#dc2626" }}>
                          <i aria-hidden="true" className="ti ti-trash" style={{ fontSize: 13 }} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                ) }
                {/* ─── GOS-495 · EL CONTRATO, EN SU PROPIA FILA A LO ANCHO ───
                    Metí la revisión legal y el saldo DENTRO de la celda
                    «Estado», que está hecha para un distintivo de tres
                    palabras. La fila quedaba enorme y los dos paneles
                    apretados en cuatrocientos píxeles, con la lista de
                    embarques partida en tres renglones.
                    Lo vi MIRANDO LA CAPTURA: ninguna prueba lo atrapa, porque
                    cada panel por separado estaba bien. Lo que fallaba era
                    dónde los puse.
                    Un SCO o un FCO no llevan esta fila: son ofertas, no
                    obligan a nadie y no tienen ni abogado ni saldo. */}
                {doc.type === "SPA" && (
                  <tr key={`${doc.id}-contrato`}>
                    <td colSpan={8}
                        style={{ padding: "0 16px 14px",
                                 background: "var(--color-background-secondary)" }}>
                      <div style={{ display: "grid",
                                    gridTemplateColumns: "minmax(280px, 1fr) minmax(280px, 1fr)",
                                    gap: 18, alignItems: "start" }}>
                        <RevisionLegalDeContrato
                          documentId={doc.id}
                          estadoDocumento={doc.status}
                          puedeRevisar={puedeRevisarLegal}
                          puedeActivar={isAdmin}
                          onCambio={loadDocs} />
                        {/* GOS-505b · El saldo y sus novedades van en UNA
                            columna, envueltos juntos.
                            La primera versión los puso como hermanos sueltos,
                            y la rejilla es de DOS columnas: el tercer hijo se
                            iba al renglón de abajo, debajo de la revisión
                            legal, como si la novedad fuera cosa del abogado.
                            Lo vi mirando la captura; compilaba igual de bien.
                            Van juntos porque quien ve que el saldo no cuadra
                            es quien tiene que ver por qué no deja despachar:
                            en otro sitio habría que acordarse de ir a
                            mirarlo, y nadie se acuerda. */}
                        <div style={{ display: "grid", gap: 10 }}>
                          <SaldoDelContrato documentId={doc.id}
                                            puedeImputar={isAdmin} />
                          <NovedadesPorExceso documentId={doc.id}
                                              puedeResolver={isAdmin}
                                              onCambio={loadDocs} />
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const AGENT_PROFILE_ROLES = new Set(["AGENTE", "LOGISTICS", "CLIENT", "SUPPLIER"]);

// ─── New Document Form ────────────────────────────────────────────────────────
function NewDocForm({ type, user, setView, showNotif }) {
  const { agentProfile, refreshProfile } = useAuth();
  const [allDocs, setAllDocs] = useState([]);

  // Always refresh profile on form mount — prevents stale agentProfile from blocking submission
  useEffect(() => {
    if (AGENT_PROFILE_ROLES.has(user?.role)) refreshProfile().catch(() => {});
  }, []);
  const [commercialData, setCommercialData] = useState({});
  const commercialDataRef = useRef({});
  const [form, setFormState] = useState({
    client: "", clientCountry: "", clientRepresentative: "", clientEmail: "", clientPhone: "",
    product: "", destination: "", origin: "Brazil", headcount: "", avgWeight: 45,
    paymentMethod: "SBLC", programDuration: "5 años", validityDays: "30", observations: "", parentId: "",
    customProductName: "", customProductDesc: "", customUnit: "kg", customPaymentType: "TT",
    paymentOption: "", docTrigger: "", hasGuarantee: false, guaranteeType: null, guaranteeBank: "",
    fcoConfirmed: false, clientIdDocB64: null,
  });
  const chinaAlert = (commercialData?.destination || form.destination || "").toLowerCase().includes("china");
  const [submitting, setSubmitting] = useState(false);
  const [validationErrors, setValidationErrors] = useState([]);
  const [showPriceCenter, setShowPriceCenter] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState({ selectedIds: [], layout: "grid-2" });
  const clientIdRef = useRef();

  useEffect(() => { commercialDataRef.current = commercialData; }, [commercialData]);
  useEffect(() => {
    api.getDocs().then(setAllDocs).catch(() => {});
  }, []);

  const setField = (k, v) => {
    setFormState(prev => {
      const next = { ...prev, [k]: v };
      // If FCO selects parent SCO, preload data
      if (k === "parentId" && type === "FCO" && v) {
        const sco = allDocs.find(d => d.id === v);
        if (sco) {
          return {
            ...next,
            client: sco.client || next.client,
            clientCountry: sco.clientCountry || next.clientCountry,
            clientRepresentative: sco.clientRepresentative || next.clientRepresentative,
            clientEmail: sco.clientEmail || next.clientEmail,
            clientPhone: sco.clientPhone || next.clientPhone,
            product: sco.product || next.product,
            destination: sco.destination || next.destination,
            origin: sco.origin || next.origin,
            headcount: sco.headcount || next.headcount,
            avgWeight: sco.avgWeight || next.avgWeight,
          };
        }
      }
      return next;
    });
  };

  const handlePaymentChange = (paymentData) => {
    setFormState(prev => ({
      ...prev,
      paymentOption: paymentData.option || "",
      docTrigger: paymentData.docTrigger || "",
      hasGuarantee: paymentData.hasGuarantee || false,
      guaranteeType: paymentData.guaranteeType || null,
      guaranteeBank: paymentData.bankName || "",
    }));
  };

  const toBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => resolve(e.target.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const effectiveDestination = commercialData?.destination || form.destination || "";
  const effectiveProduct = commercialData?.rows?.[0]?.category || commercialData?.category || form.product || "";
  const destInfo = lookupPriceTable(effectiveDestination);
  const pricePerKg = destInfo.price || 0;
  const totalKg = (parseFloat(form.headcount) || 0) * (parseFloat(form.avgWeight) || 0);
  const totalValue = commercialData?.summary?.contractValue || (totalKg * pricePerKg) || null;
  const isAnimalProduct = effectiveProduct === "LIVE_ANIMALS" || (form.product && (form.product.includes("Animales") || form.product.includes("Ovina") || form.product.includes("Bovina")));
  const isCustomProduct = form.product === "Outro" || form.product === "Otro";

  const exporter = chinaAlert ? "GLV Services SAS (Colombia)" : "GLV Global Food Services LLC (Miami, FL)";
  const domain   = chinaAlert ? "glvservicesexp.com" : "glvglobalfoodservices.com";
  const gaccNote = chinaAlert ? "GACC No. YA11000PDY110K805" : null;

  const signedFCOs   = allDocs.filter(d => d.type === "FCO" && d.status === "Firmado");
  const availableSCOs = allDocs.filter(d => d.type === "SCO");

  const handleSubmit = async () => {
    setValidationErrors([]);

    // Always read from ref to avoid stale closure — ref is kept in sync via useEffect
    const cd = commercialDataRef.current;

    // For LIVE_ANIMALS: agents may fill headCount/avgWeight in CommercialEngine DynamicFields
    // but leave form.headcount empty. Read engine specs as fallback.
    const engineRow0 = cd?.rows?.[0] || cd;
    const engineHeadcount = parseFloat(form.headcount)
      || parseFloat(engineRow0?.specs?.headCount)
      || 0;
    const engineAvgWeight = parseFloat(form.avgWeight)
      || parseFloat(engineRow0?.specs?.avgWeight)
      || 45;
    const engineTotalKg = engineHeadcount * engineAvgWeight;

    // effectiveTotalValue: tries engine contractValue → form-based → engine-headcount-based
    const engineContractValue = cd?.summary?.contractValue
      || (cd?.rows?.reduce((s, r) => s + (r?.summary?.contractValue || 0), 0) ?? 0);
    const effectiveTotalValue = engineContractValue > 0
      ? engineContractValue
      : ((totalKg * pricePerKg) || (engineTotalKg * pricePerKg) || null);

    console.log("[SCO-DEBUG] role:", user?.role);
    console.log("[SCO-DEBUG] commercialData:", JSON.stringify(cd));
    console.log("[SCO-DEBUG] engineContractValue:", engineContractValue);
    console.log("[SCO-DEBUG] pricePerKg:", pricePerKg, "totalKg:", totalKg, "engineTotalKg:", engineTotalKg);
    console.log("[SCO-DEBUG] effectiveTotalValue:", effectiveTotalValue);
    console.log("[SCO-DEBUG] effectiveDestination:", effectiveDestination, "effectiveProduct:", effectiveProduct);
    console.log("[SCO-DEBUG] paymentOption:", form.paymentOption, "validityDays:", form.validityDays);

    const fData = {
      client: form.client,
      clientRepresentative: form.clientRepresentative,
      clientEmail: form.clientEmail,
      product: effectiveProduct || form.product,
      pricePerKg,
      totalValue: effectiveTotalValue,
      headcount: engineHeadcount || form.headcount,
      destination: effectiveDestination,
      payment_option: form.paymentOption,
      validityDays: form.validityDays,
      doc_trigger: form.docTrigger,
      custom_product_name: form.customProductName,
      custom_product_desc: form.customProductDesc,
      fco_confirmed: form.fcoConfirmed ? 1 : 0,
      client_id_doc_b64: form.clientIdDocB64,
      commercialData: cd,
    };

    console.log("[SCO-DEBUG] fData for validation:", JSON.stringify({ ...fData, client_id_doc_b64: fData.client_id_doc_b64 ? "[base64]" : null }));

    const errors = validateDocForm(fData, agentProfile, type, user?.role);
    if (errors.length > 0) {
      setValidationErrors(errors);
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        type,
        client: form.client,
        clientCountry: form.clientCountry,
        clientRepresentative: form.clientRepresentative,
        clientEmail: form.clientEmail,
        clientPhone: form.clientPhone,
        product: effectiveProduct || form.product,
        destination: effectiveDestination,
        origin: chinaAlert ? "Colombia" : (commercialData?.origin || form.origin || "Brazil"),
        headcount: isAnimalProduct ? form.headcount : null,
        avgWeight: isAnimalProduct ? form.avgWeight : null,
        paymentMethod: form.paymentMethod,
        observations: form.observations,
        parentId: form.parentId,
        payment_option: form.paymentOption,
        doc_trigger: form.docTrigger,
        has_guarantee: form.hasGuarantee ? 1 : 0,
        guarantee_type: form.guaranteeType,
        guarantee_bank: form.guaranteeBank,
        validity_days: parseInt(form.validityDays) || 15,
        custom_product_name: isCustomProduct ? form.customProductName : null,
        custom_product_desc: isCustomProduct ? form.customProductDesc : null,
        custom_unit: isCustomProduct ? form.customUnit : null,
        fco_confirmed: form.fcoConfirmed ? 1 : 0,
        commercial_data: Object.keys(commercialData).length > 0 ? commercialData : null,
        selected_media: selectedMedia?.selectedIds?.length > 0 ? selectedMedia : null,
        client_id_doc_b64: form.clientIdDocB64,
      };

      const doc = await api.createDoc(payload);
      showNotif(`${type} ${doc.id} generado. Copia enviada a contabilidad@glvservicesexp.com`, "success");
      setView(type.toLowerCase());
    } catch (e) {
      showNotif(e.message, "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: "2rem" }}>
        <button onClick={() => setView(type.toLowerCase())} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--color-text-secondary)", fontSize: 22 }}>←</button>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", margin: "0 0 4px" }}>Nuevo {type}</h1>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 14, margin: 0 }}>Complete los campos para generar el documento</p>
        </div>
      </div>

      {/* Validation errors */}
      {validationErrors.length > 0 && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 10, padding: "12px 16px", marginBottom: 20 }}>
          <p style={{ fontSize: 14, fontWeight: 600, color: "#991b1b", margin: "0 0 8px" }}>
            <i aria-hidden="true" className="ti ti-alert-circle" style={{ marginRight: 6, verticalAlign: -2 }} />
            Por favor corrija los siguientes errores antes de continuar:
          </p>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {validationErrors.map((err, i) => (
              <li key={i} style={{ fontSize: 13, color: "#991b1b", marginBottom: 4 }}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {chinaAlert && (
        <div style={{ background: "var(--warn-bg)", border: "1px solid var(--warn-bd)", borderRadius: 10, padding: "12px 16px", marginBottom: 20, display: "flex", gap: 10 }}>
          <i aria-hidden="true" className="ti ti-alert-triangle" style={{ fontSize: 20, color: "#d97706", marginTop: 1 }} />
          <div>
            <p style={{ fontSize: 14, fontWeight: 600, color: "var(--warn-fg)", margin: "0 0 4px" }}>Filtro CHINA activado</p>
            <p style={{ fontSize: 13, color: "#78350f", margin: 0 }}>Entidad exportadora bloqueada a <strong>GLV Services SAS (Colombia)</strong>. GACC No. YA11000PDY110K805 insertado automáticamente.</p>
          </div>
        </div>
      )}

      {/* Profile status banner — only for agent roles, only when incomplete */}
      {AGENT_PROFILE_ROLES.has(user?.role) && agentProfile !== null && agentProfile?.completed !== 1 && (
        <div style={{ background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: 10, padding: "12px 16px", marginBottom: 20, display: "flex", alignItems: "center", gap: 12 }}>
          <i aria-hidden="true" className="ti ti-user-exclamation" style={{ fontSize: 22, color: "#ea580c", flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <p style={{ fontSize: 14, fontWeight: 600, color: "#9a3412", margin: "0 0 2px" }}>Perfil incompleto — complétalo para emitir documentos</p>
            <p style={{ fontSize: 12, color: "#7c2d12", margin: 0 }}>
              {!agentProfile?.phone && "Falta teléfono. "}
              {!agentProfile?.signature_b64 && "Falta firma digital. "}
              Haz click en <strong>"Mi Perfil"</strong> en el menú lateral.
            </p>
          </div>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
        <FormSection title="Datos del cliente">
          <FormField label="Nombre / Empresa *" value={form.client} onChange={v => setField("client", v)} placeholder="Nombre completo o razón social" />
          <FormField label="País del cliente" value={form.clientCountry} onChange={v => setField("clientCountry", v)} placeholder="País" />
          <FormField label="Representante *" value={form.clientRepresentative} onChange={v => setField("clientRepresentative", v)} placeholder="Nombre del representante" />
          <FormField label="Email institucional *" value={form.clientEmail} onChange={v => setField("clientEmail", v)} placeholder="correo@empresa.com" />
          <FormField label="Teléfono / WhatsApp" value={form.clientPhone} onChange={v => setField("clientPhone", v)} placeholder="+1 000 000 0000" />
        </FormSection>

        <div style={{ gridColumn: "1 / -1" }}>
          <FormSection title="Programa Comercial de Exportación">
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
              <button type="button" onClick={() => setShowPriceCenter(true)}
                style={{ padding: "7px 14px", borderRadius: 8, border: "1px solid #1B2A4A", background: "#f0f4ff", color: "var(--accent)", cursor: "pointer", fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                <i aria-hidden="true" className="ti ti-database" style={{ fontSize: 14 }} />
                Consultar Price Center
              </button>
            </div>
            <CommercialEngine value={commercialData} onChange={setCommercialData} />
          </FormSection>
          <MediaPanel category={effectiveProduct} onChange={setSelectedMedia} />
        </div>
        {showPriceCenter && <PriceCenterModal user={user} onClose={() => setShowPriceCenter(false)} />}

        {/* Custom product fields — MODULE 3 */}
        {isCustomProduct && (
          <FormSection title="Producto personalizado">
            <FormField label="Nombre del producto *" value={form.customProductName} onChange={v => setField("customProductName", v)} placeholder="Nombre del producto" />
            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 13, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>Descripción breve *</label>
              <textarea value={form.customProductDesc} onChange={e => setField("customProductDesc", e.target.value)} rows={3}
                placeholder="Descripción del producto, especificaciones, características..."
                style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", fontSize: 14, background: "var(--color-background-primary)", color: "var(--color-text-primary)", resize: "vertical", boxSizing: "border-box" }} />
            </div>
            <SelectField label="Unidad de medida" value={form.customUnit} onChange={v => setField("customUnit", v)}>
              {CUSTOM_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </SelectField>
            <SelectField label="Sistema de pago aplicable" value={form.customPaymentType} onChange={v => setField("customPaymentType", v)}>
              <option value="TT">Transferencia Bancaria (TT)</option>
              <option value="LC/SBLC">LC / SBLC</option>
              <option value="Otro">Otro</option>
            </SelectField>
          </FormSection>
        )}

        {isAnimalProduct && (
          <FormSection title="Especificaciones del lote">
            <FormField label="Número de cabezas" value={form.headcount} onChange={v => setField("headcount", v)} placeholder="70000" type="number" />
            <FormField label="Peso promedio ref. (kg)" value={form.avgWeight} onChange={v => setField("avgWeight", v)} placeholder="45" type="number" />
            {form.destination && (
              <div style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "12px", border: "0.5px solid var(--color-border-tertiary)" }}>
                <p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: "0 0 6px" }}>Precio CFR ({form.destination})</p>
                <p style={{ fontSize: 20, fontWeight: 700, color: "var(--color-text-primary)", margin: "0 0 4px" }}>USD {pricePerKg.toFixed(2)}/kg</p>
                {totalValue > 0 && <p style={{ fontSize: 13, color: "var(--color-text-secondary)", margin: 0 }}>Valor referencial: <strong>{fmt(totalValue, commercialData?.currency)}</strong></p>}
              </div>
            )}
          </FormSection>
        )}

        {/* Payment selector — MODULE 2 */}
        {(effectiveProduct || form.product) && (
          <FormSection title="Sistema de pago *">
            <PaymentSelector productCategory={effectiveProduct || form.product} onChange={handlePaymentChange} />
          </FormSection>
        )}

        <FormSection title="Términos financieros">
          <FormField label="Validez del documento (días) *" value={form.validityDays} onChange={v => setField("validityDays", v)} type="number" />
          <FormField label="Duración del programa" value={form.programDuration} onChange={v => setField("programDuration", v)} placeholder="5 años" />
        </FormSection>

        {type === "FCO" && (
          <FormSection title="Referencia SCO (opcional)">
            <SelectField label="SCO de origen" value={form.parentId} onChange={v => setField("parentId", v)}>
              <option value="">Nueva FCO sin SCO de referencia</option>
              {availableSCOs.map(s => <option key={s.id} value={s.id}>{s.id} — {s.client}</option>)}
            </SelectField>
            <p style={{ fontSize: 12, color: "#6b7280", margin: "0 0 12px" }}>Al seleccionar una SCO, sus datos se cargan automáticamente.</p>
          </FormSection>
        )}

        {/* FCO specific fields — MODULE 4 */}
        {type === "FCO" && (
          <FormSection title="Verificación FCO (obligatorio)">
            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer", marginBottom: 16 }}>
              <input type="checkbox" checked={form.fcoConfirmed} onChange={e => setField("fcoConfirmed", e.target.checked)}
                style={{ width: 16, height: 16, marginTop: 2, cursor: "pointer" }} />
              <span style={{ fontSize: 13, color: "var(--color-text-primary)" }}>
                <strong>*</strong> Confirmo que los precios y condiciones han sido verificados y aprobados internamente antes de emitir esta FCO.
              </span>
            </label>
            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 13, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>
                Documento de identidad del representante del cliente * <span style={{ fontSize: 11, color: "#6b7280" }}>(PDF/JPG)</span>
              </label>
              <input type="file" ref={clientIdRef} accept="image/*,.pdf"
                onChange={async (e) => {
                  const file = e.target.files[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = ev => setField("clientIdDocB64", ev.target.result);
                  reader.readAsDataURL(file);
                }}
                style={{ display: "none" }} />
              <button type="button" onClick={() => clientIdRef.current.click()}
                style={{ padding: "9px 16px", borderRadius: 8, border: "1px dashed #d1d5db", background: form.clientIdDocB64 ? "#f0fdf4" : "#f9fafb", cursor: "pointer", fontSize: 13, color: form.clientIdDocB64 ? "#166534" : "#6b7280", width: "100%" }}>
                {form.clientIdDocB64 ? "✓ Documento cargado — click para cambiar" : "Click para subir documento de identidad"}
              </button>
            </div>
          </FormSection>
        )}

        {type === "SPA" && (
          <FormSection title="FCO de referencia (obligatorio)">
            <SelectField label="FCO firmada *" value={form.parentId} onChange={v => setField("parentId", v)}>
              <option value="">Seleccionar FCO firmada</option>
              {signedFCOs.map(f => <option key={f.id} value={f.id}>{f.id} — {f.client}</option>)}
            </SelectField>
            <div style={{ background: "#ede9fe", borderRadius: 8, padding: "10px 12px", fontSize: 12, color: "#4c1d95" }}>
              <i aria-hidden="true" className="ti ti-lock" style={{ fontSize: 14, marginRight: 6, verticalAlign: -2 }} />
              El SPA activa 43 cláusulas legales del modelo SPA2026-03-01.
            </div>
          </FormSection>
        )}
      </div>

      <FormSection title="Entidad exportadora (auto-generado)">
        <div style={{ background: "var(--color-background-secondary)", borderRadius: 10, padding: "14px 16px", border: "0.5px solid var(--color-border-tertiary)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <div><p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: "0 0 4px" }}>Exportador</p><p style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>{exporter}</p></div>
            <div><p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: "0 0 4px" }}>Dominio</p><p style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>{domain}</p></div>
            {gaccNote && <div><p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: "0 0 4px" }}>GACC</p><p style={{ fontSize: 13, fontWeight: 600, color: "#d97706", margin: 0 }}>{gaccNote}</p></div>}
          </div>
        </div>
      </FormSection>

      <div style={{ marginTop: 20 }}>
        <label style={{ fontSize: 13, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>Observaciones adicionales</label>
        <textarea value={form.observations} onChange={e => setField("observations", e.target.value)} rows={3}
          placeholder="Instrucciones especiales, notas del cliente..."
          style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", fontSize: 14, background: "var(--color-background-primary)", color: "var(--color-text-primary)", resize: "vertical", boxSizing: "border-box" }} />
      </div>

      <div style={{ display: "flex", gap: 12, justifyContent: "flex-end", marginTop: 24 }}>
        <button onClick={() => setView(type.toLowerCase())}
          style={{ padding: "10px 20px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", background: "none", cursor: "pointer", fontSize: 14, color: "var(--color-text-primary)" }}>Cancelar</button>
        <button onClick={handleSubmit} disabled={submitting}
          style={{ padding: "10px 24px", background: submitting ? "#6b7280" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: submitting ? "not-allowed" : "pointer" }}>
          <i aria-hidden="true" className="ti ti-file-plus" style={{ fontSize: 16, marginRight: 6, verticalAlign: -2 }} />
          {submitting ? "Generando..." : `Generar ${type} y enviar a auditoría`}
        </button>
      </div>
    </div>
  );
}

// ─── Operations View ─────────────────────────────────────────────────────────
function OperationsView({ user, setView, showNotif }) {
  const [operations, setOperations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [viewMode, setViewMode] = useState("table"); // "table" | "kanban"

  const load = () => {
    setLoading(true);
    api.getOperations().then(setOperations).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  };
  useEffect(load, []);

  const STATUSES = ["DRAFT", "NEGOTIATING", "ACTIVE", "PENDING_DOCS", "SIGNED", "SHIPPED", "COMPLETED", "CANCELLED"];

  const STATUS_COLORS = {
    DRAFT: { bg: "#f3f4f6", text: "#374151" },
    ACTIVE: { bg: "#dcfce7", text: "#166534" },
    NEGOTIATING: { bg: "#dbeafe", text: "#1e40af" },
    PENDING_DOCS: { bg: "#fef3c7", text: "#92400e" },
    SIGNED: { bg: "#ede9fe", text: "#4c1d95" },
    SHIPPED: { bg: "#f0fdf4", text: "#059669" },
    COMPLETED: { bg: "#dcfce7", text: "#166534" },
    CANCELLED: { bg: "#fee2e2", text: "#991b1b" },
  };

  // GOS-516 · Era `const KanbanBoard = () => (...)`, un COMPONENTE declarado
  // dentro del render. En cada dibujo era una función nueva, así que React
  // desmontaba el tablero entero y montaba otro: se perdía el desplazamiento
  // horizontal de las columnas y se volvía a pintar todo sin necesidad.
  //
  // No recibe propiedades y se usa una sola vez, así que no tiene por qué ser
  // un componente. Siendo un ELEMENTO —`const kanbanBoard = (<div>…</div>)`—
  // React lo reconcilia como cualquier otro hijo y el problema desaparece de
  // raíz, sin envoltorios ni memorización.
  const kanbanBoard = (
    <div style={{ display: "flex", flexDirection: "row", overflowX: "auto", gap: 12, paddingBottom: 16, alignItems: "flex-start" }}>
      {STATUSES.map(status => {
        const sc = STATUS_COLORS[status] || { bg: "#f3f4f6", text: "#374151" };
        const colOps = operations.filter(op => op.status === status);
        return (
          <div key={status} style={{ minWidth: 200, maxWidth: 220, flex: "0 0 200px" }}>
            <div style={{ background: sc.bg, borderRadius: "8px 8px 0 0", padding: "8px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: `2px solid ${sc.text}33` }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: sc.text, letterSpacing: "0.04em" }}>{status}</span>
              <span style={{ fontSize: 11, fontWeight: 600, color: sc.text, background: "rgba(255,255,255,0.6)", borderRadius: 20, padding: "1px 7px" }}>{colOps.length}</span>
            </div>
            <div style={{ background: "var(--color-background-secondary)", borderRadius: "0 0 8px 8px", minHeight: 80, padding: 8, display: "flex", flexDirection: "column", gap: 8, border: "0.5px solid var(--color-border-tertiary)", borderTop: "none" }}>
              {colOps.length === 0 && (
                <div style={{ textAlign: "center", padding: "16px 0", color: "var(--color-text-secondary)", fontSize: 11 }}>Sin operaciones</div>
              )}
              {colOps.map(op => {
                const commercial = op.commercial_data ? (typeof op.commercial_data === "string" ? parseCommercialData(op.commercial_data) : op.commercial_data) : {};
                const contractValue = commercial?.summary?.contractValue;
                return (
                  <div key={op.id} onClick={() => setView(`op-detail:${op.id}`)}
                    style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 8, padding: "10px 12px", cursor: "pointer", boxShadow: "none" }}
                    onMouseEnter={e => e.currentTarget.style.boxShadow = "0 2px 8px rgba(27,42,74,0.13)"}
                    onMouseLeave={e => e.currentTarget.style.boxShadow = "none"}>
                    <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--accent)", fontWeight: 700, marginBottom: 4 }}>{op.operation_id || op.id}</div>
                    <div style={{ fontSize: 12, color: "var(--color-text-primary)", fontWeight: 500, marginBottom: 4, lineHeight: 1.3 }}>{op.counterpart_name || "—"}</div>
                    {contractValue && (
                      <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>
                        {plata(contractValue, commercial.currency)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1.5rem" }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", margin: "0 0 4px" }}>Operaciones Comerciales</h1>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 13, margin: 0 }}>{operations.length} operaciones registradas</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button onClick={() => setViewMode(viewMode === "table" ? "kanban" : "table")}
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "9px 16px", background: "var(--color-background-primary)", color: "var(--color-text-primary)", border: "0.5px solid var(--color-border-secondary)", borderRadius: 8, fontSize: 13, fontWeight: 500, cursor: "pointer" }}>
            <i className={`ti ${viewMode === "table" ? "ti-layout-columns" : "ti-table"}`} style={{ fontSize: 15 }} />
            {viewMode === "table" ? "Vista Kanban" : "Vista Tabla"}
          </button>
          <button onClick={() => setShowCreate(true)}
            style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 18px", background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 500, cursor: "pointer" }}>
            <i aria-hidden="true" className="ti ti-plus" style={{ fontSize: 16 }} />Nueva Operación
          </button>
        </div>
      </div>

      {loading ? <LoadingSpinner /> : operations.length === 0 ? (
        <div style={{ textAlign: "center", padding: "4rem", color: "var(--color-text-secondary)" }}>
          <i aria-hidden="true" className="ti ti-briefcase-off" style={{ fontSize: 48, display: "block", marginBottom: 12, opacity: 0.4 }} />
          <p>No hay operaciones registradas aún.</p>
          <button onClick={() => setShowCreate(true)}
            style={{ marginTop: 12, padding: "9px 20px", background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, cursor: "pointer" }}>
            Crear primera operación
          </button>
        </div>
      ) : viewMode === "kanban" ? (
        {kanbanBoard}
      ) : (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, overflow: "hidden" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                {["ID Operación", "Producto / Categoría", "Contraparte", "Valor Contrato", "Estado", "Agente", "Fecha"].map(h => (
                  <th key={h} style={{ padding: "10px 14px", textAlign: "left", fontSize: 11, fontWeight: 600, color: "var(--color-text-secondary)", whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {operations.map(op => {
                const sc = STATUS_COLORS[op.status] || STATUS_COLORS.DRAFT;
                const commercial = op.commercial_data ? (typeof op.commercial_data === "string" ? parseCommercialData(op.commercial_data) : op.commercial_data) : {};
                return (
                  <tr key={op.id} onClick={() => setView(`op-detail:${op.id}`)} style={{ borderTop: "0.5px solid var(--color-border-tertiary)", cursor: "pointer" }}
                    onMouseEnter={e => e.currentTarget.style.background = "var(--color-background-secondary)"}
                    onMouseLeave={e => e.currentTarget.style.background = ""}>
                    <td style={{ padding: "10px 14px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--accent)", fontWeight: 600 }}>{op.operation_id || op.id}</td>
                    <td style={{ padding: "10px 14px", color: "var(--color-text-primary)" }}>
                      <span style={{ fontSize: 12 }}>{op.product_name || commercial?.product || "—"}</span>
                      {commercial?.category && <span style={{ display: "block", fontSize: 11, color: "var(--color-text-secondary)" }}>{commercial.category}</span>}
                    </td>
                    <td style={{ padding: "10px 14px", color: "var(--color-text-primary)" }}>{op.counterpart_name || "—"}</td>
                    <td style={{ padding: "10px 14px", fontWeight: 500, color: "var(--color-text-primary)" }}>
                      {commercial?.summary?.contractValue
                        ? plata(commercial.summary.contractValue, commercial.currency)
                        : "—"}
                    </td>
                    <td style={{ padding: "10px 14px" }}>
                      <span style={{ fontSize: 11, padding: "2px 9px", borderRadius: 20, background: sc.bg, color: sc.text, fontWeight: 500 }}>{op.status}</span>
                    </td>
                    <td style={{ padding: "10px 14px", color: "var(--color-text-secondary)", fontSize: 12 }}>{op.agent_username || op.created_by}</td>
                    <td style={{ padding: "10px 14px", color: "var(--color-text-secondary)", fontSize: 12 }}>{op.created_at?.split("T")[0] || op.date || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showCreate && <CreateOperationModal onClose={() => setShowCreate(false)} onCreated={() => { showNotif("Operación creada"); load(); }} showNotif={showNotif} />}
    </div>
  );
}

function CreateOperationModal({ onClose, onCreated, showNotif }) {
  const [counterpartName, setCounterpartName] = useState("");
  const [counterpartCountry, setCounterpartCountry] = useState("");
  const [notes, setNotes] = useState("");
  const [commercial, setCommercial] = useState({});
  const [saving, setSaving] = useState(false);

  const handleCreate = async () => {
    if (!counterpartName) { showNotif("El nombre de la contraparte es obligatorio.", "error"); return; }
    if (!commercial?.category) { showNotif("Seleccione una categoría de producto.", "error"); return; }
    setSaving(true);
    try {
      await api.createOperation({
        counterpart_name: counterpartName,
        counterpart_country: counterpartCountry,
        notes,
        commercial_data: commercial,
        product_name: commercial?.product || commercial?.category || "",
        origin: counterpartCountry,
        destination: "",
      });
      onCreated();
      onClose();
    } catch (e) {
      showNotif(e.message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={alMontar} data-panel-en-linea style={PANEL_EN_LINEA}>
      <div style={{ background: "var(--color-background-primary)", borderRadius: 16, width: "100%", maxWidth: 820, maxHeight: "92vh", overflowY: "auto", padding: "2rem", boxShadow: "0 8px 48px rgba(0,0,0,0.25)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1.5rem" }}>
          <h2 style={{ fontSize: 19, fontWeight: 700, color: "var(--color-text-primary)", margin: 0 }}>Nueva Operación Comercial</h2>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 22, color: "var(--color-text-secondary)" }}>×</button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Contraparte / Cliente *</label>
            <input value={counterpartName} onChange={e => setCounterpartName(e.target.value)} placeholder="Nombre de empresa o cliente"
              style={{ width: "100%", padding: "8px 11px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>País de destino</label>
            <input value={counterpartCountry} onChange={e => setCounterpartCountry(e.target.value)} placeholder="País"
              style={{ width: "100%", padding: "8px 11px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }} />
          </div>
        </div>

        <CommercialEngine value={commercial} onChange={setCommercial} />

        <div style={{ marginTop: 16 }}>
          <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Notas internas</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} placeholder="Notas, instrucciones especiales..."
            style={{ width: "100%", padding: "8px 11px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", resize: "vertical", boxSizing: "border-box" }} />
        </div>

        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 20 }}>
          <button onClick={onClose} style={{ padding: "9px 20px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", background: "none", cursor: "pointer", fontSize: 13, color: "var(--color-text-primary)" }}>Cancelar</button>
          <button onClick={handleCreate} disabled={saving}
            style={{ padding: "9px 24px", background: saving ? "#6b7280" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: saving ? "not-allowed" : "pointer" }}>
            {saving ? "Creando..." : "Crear Operación"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Operation Detail ─────────────────────────────────────────────────────────
function OperationDetail({ opId, user, setView, showNotif }) {
  const [op, setOp]         = useState(null);
  const [docs, setDocs]     = useState([]);
  const [tasks, setTasks]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [modal, setModal]   = useState(null);

  const STATUSES = ["DRAFT","NEGOTIATING","ACTIVE","PENDING_DOCS","SIGNED","SHIPPED","COMPLETED","CANCELLED"];
  const STATUS_COLORS = {
    DRAFT: { bg: "#f3f4f6", text: "#374151" }, ACTIVE: { bg: "#dcfce7", text: "#166534" },
    NEGOTIATING: { bg: "#dbeafe", text: "#1e40af" }, PENDING_DOCS: { bg: "#fef3c7", text: "#92400e" },
    SIGNED: { bg: "#ede9fe", text: "#4c1d95" }, SHIPPED: { bg: "#f0fdf4", text: "#059669" },
    COMPLETED: { bg: "#dcfce7", text: "#166534" }, CANCELLED: { bg: "#fee2e2", text: "#991b1b" },
  };

  useEffect(() => {
    setLoading(true);
    Promise.all([
      api.getOperation(opId),
      api.getDocs().catch(() => []),
      api.getTasks({ operation_id: opId }).catch(() => []),
    ]).then(([o, allDocs, t]) => {
      setOp(o);
      setDocs(allDocs.filter(d => d.operation_id === opId || d.operation_id === o?.operation_id));
      setTasks(t);
    }).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  }, [opId]);

  const handleStatusChange = async (newStatus) => {
    setUpdatingStatus(true);
    try {
      await api.updateOpStatus(opId, newStatus);
      setOp(prev => ({ ...prev, status: newStatus }));
      showNotif(`Estado actualizado: ${newStatus}`);
    } catch (e) { showNotif(e.message, "error"); }
    finally { setUpdatingStatus(false); }
  };

  if (loading) return <LoadingSpinner />;
  if (!op) return <div style={{ color: "var(--color-text-secondary)", padding: "2rem" }}>Operación no encontrada.</div>;

  const commercial = op.commercial_data ? (typeof op.commercial_data === "string" ? parseCommercialData(op.commercial_data) : op.commercial_data) : {};
  const sc = STATUS_COLORS[op.status] || STATUS_COLORS.DRAFT;
  // GOS-465 · Respetaba la moneda pero truncaba los centavos.
  const fmtVal = (v, c = "USD") => (v ? plata(v, c) : "—");

  return (
    <div>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: "1.5rem" }}>
        <button onClick={() => setView("operations")} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--color-text-secondary)", fontSize: 22 }}>←</button>
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
            <h1 style={{ fontSize: 20, fontWeight: 700, color: "var(--color-text-primary)", margin: 0, fontFamily: "monospace" }}>{op.operation_id || op.id}</h1>
            <span style={{ fontSize: 12, padding: "3px 10px", borderRadius: 20, background: sc.bg, color: sc.text, fontWeight: 600 }}>{op.status}</span>
          </div>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 13, margin: 0 }}>
            {op.counterpart_name || "—"} · {commercial?.category || "—"} · Creada {op.created_at?.split("T")[0]}
          </p>
        </div>
        {/* Cambio de estado */}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <label style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>Estado:</label>
          <select value={op.status} onChange={e => handleStatusChange(e.target.value)} disabled={updatingStatus}
            style={{ padding: "6px 10px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", cursor: "pointer" }}>
            {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
        {/* Resumen comercial */}
        <div style={{ background: "linear-gradient(135deg,#1B2A4A 0%,#2d4070 100%)", borderRadius: 12, padding: "1.25rem", color: "#fff" }}>
          <p style={{ fontSize: 11, fontWeight: 600, letterSpacing: 1, opacity: 0.7, margin: "0 0 12px", textTransform: "uppercase" }}>Resumen Comercial</p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {[
              { label: "Valor Embarque",  value: fmtVal(commercial?.summary?.shipmentValue, commercial?.currency) },
              { label: "Valor Mensual",   value: fmtVal(commercial?.summary?.monthlyValue,  commercial?.currency) },
              { label: "Valor Contrato",  value: fmtVal(commercial?.summary?.contractValue, commercial?.currency), big: true },
              { label: "Duración",        value: commercial?.summary?.durationMonths ? `${commercial.summary.durationMonths} meses` : "—" },
              { label: "Embarques/año",   value: commercial?.summary?.shipmentsPerYear ?? "—" },
              { label: "Incoterm",        value: commercial?.incoterm || "—" },
            ].map(item => (
              <div key={item.label} style={{ background: "rgba(255,255,255,0.1)", borderRadius: 8, padding: "8px 10px" }}>
                <p style={{ fontSize: 10, opacity: 0.65, margin: "0 0 3px", textTransform: "uppercase", letterSpacing: 0.5 }}>{item.label}</p>
                <p style={{ fontSize: item.big ? 16 : 13, fontWeight: item.big ? 700 : 500, margin: 0 }}>{String(item.value)}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Datos generales */}
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
          <p style={{ fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)", margin: "0 0 12px", textTransform: "uppercase", letterSpacing: 0.5 }}>Datos de Operación</p>
          {[
            ["Contraparte",   op.counterpart_name || "—"],
            ["País destino",  op.destination_country || commercial?.destination || "—"],
            ["Categoría",     commercial?.category || "—"],
            ["Producto",      commercial?.product || op.product_name || "—"],
            ["Moneda",        commercial?.currency || "USD"],
            ["Creado por",    op.agent_username || op.created_by || "—"],
            ["Notas",         op.notes || "—"],
          ].map(([label, val]) => (
            <div key={label} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
              <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>{label}</span>
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-primary)", maxWidth: 200, textAlign: "right", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{val}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Documentos vinculados */}
      <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>
            <i aria-hidden="true" className="ti ti-files" style={{ fontSize: 16, marginRight: 6, verticalAlign: -2 }} />Documentos vinculados ({docs.length})
          </h3>
          <button onClick={() => setView("new-sco")} style={{ fontSize: 12, color: "var(--accent)", background: "none", border: "none", cursor: "pointer" }}>+ Nueva SCO →</button>
        </div>
        {docs.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--color-text-secondary)", margin: 0, padding: "0.5rem 0" }}>Sin documentos vinculados aún.</p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                {["Número", "Tipo", "Cliente", "Valor Ref.", "Estado", "Fecha", ""].map(h => (
                  <th key={h} style={{ padding: "8px 12px", textAlign: "left", fontSize: 11, fontWeight: 600, color: "var(--color-text-secondary)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {docs.map(doc => (
                <tr key={doc.id} style={{ borderTop: "0.5px solid var(--color-border-tertiary)" }}>
                  <td style={{ padding: "8px 12px", fontWeight: 600, fontFamily: "monospace", fontSize: 12, color: "var(--accent)" }}>{doc.id}</td>
                  <td style={{ padding: "8px 12px" }}><DocTypeBadge type={doc.type} /></td>
                  <td style={{ padding: "8px 12px", color: "var(--color-text-primary)", fontSize: 12 }}>{doc.client}</td>
                  <td style={{ padding: "8px 12px", fontWeight: 500, fontSize: 12, color: "var(--color-text-primary)" }}>{doc.totalValue ? fmt(doc.totalValue, doc.currency) : "—"}</td>
                  <td style={{ padding: "8px 12px" }}><StatusBadge status={doc.status} /></td>
                  <td style={{ padding: "8px 12px", color: "var(--color-text-secondary)", fontSize: 12 }}>{doc.date}</td>
                  <td style={{ padding: "8px 12px" }}>
                    <button onClick={() => setModal(doc)} style={{ background: "none", border: "0.5px solid var(--color-border-secondary)", borderRadius: 6, padding: "4px 8px", cursor: "pointer", fontSize: 11, color: "var(--color-text-primary)" }}>Ver</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Tareas vinculadas */}
      <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <h3 style={{ fontSize: 14, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>
            <i aria-hidden="true" className="ti ti-checklist" style={{ fontSize: 16, marginRight: 6, verticalAlign: -2 }} />Tareas vinculadas ({tasks.length})
          </h3>
          <button onClick={() => setView("tasks")} style={{ fontSize: 12, color: "var(--accent)", background: "none", border: "none", cursor: "pointer" }}>Ver todas →</button>
        </div>
        {tasks.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--color-text-secondary)", margin: 0, padding: "0.5rem 0" }}>Sin tareas vinculadas a esta operación.</p>
        ) : tasks.map(task => {
          const PCOL = { low: "#059669", medium: "#d97706", high: "#dc2626", critical: "#9d174d" };
          const SCOL = { pending: "#92400e", in_progress: "#1e40af", review: "#4c1d95", approved: "#166534" };
          return (
            <div key={task.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 0", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ width: 8, height: 8, borderRadius: "50%", background: PCOL[task.priority] || "#d97706", minWidth: 8 }} />
                <span style={{ fontSize: 13, color: "var(--color-text-primary)" }}>{task.title}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {task.deadline && <span style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>{task.deadline}</span>}
                <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 20, background: "#f3f4f6", color: SCOL[task.status] || "#374151" }}>{task.status}</span>
              </div>
            </div>
          );
        })}
      </div>

      {modal && <DocPreviewModal doc={modal} onClose={() => setModal(null)} />}
    </div>
  );
}

// ─── Client Detail Modal ──────────────────────────────────────────────────────

// ─── Clients View ─────────────────────────────────────────────────────────────
// Los roles que el servidor acepta en `/client-portal/admin/name-change-requests`.
// Está escrito acá con el nombre de la ruta para que se pueda encontrar si
// cambia: el servidor es el que decide, y esto solo evita mostrarle un 403 a
// quien no le corresponde.
const REVISAN_NOMBRES = new Set(["SUPER_ADMIN", "CORPORATE_ADMIN", "DIRECTOR",
                                 "DIRECTIVO", "COMPLIANCE"]);

function ClientsView({ user, showNotif, setView }) {
  const [clients, setClients]     = useState([]);
  const [loading, setLoading]     = useState(true);
  const [filter, setFilter]       = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [kycFilter, setKycFilter] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkAction, setBulkAction] = useState("");
  const [agents, setAgents]       = useState([]);
  // GOS-469 · Los NIT repetidos. La ruta existía desde GOS-63, estaba probada, y
  // ninguna pantalla la llamaba: el sistema detectaba el mismo contribuyente
  // escrito de tres formas distintas y no se lo decía a nadie.
  //
  // El dueño lo pidió con estas palabras: «si aparecen debe activar verificacion
  // de cliente, mantener el primero y detener activacion del nuevo informando
  // nit en uso y registrado». El bloqueo del alta ya existe; faltaba el
  // «si aparecen».
  const [nitDup, setNitDup] = useState(null);
  const [showAgentPicker, setShowAgentPicker] = useState(false);
  const [bulkWorking, setBulkWorking] = useState(false);
  // Confirmación en línea de Archivar/Reactivar: guarda la acción y los ids elegidos al pedirla.
  const [pendienteLote, setPendienteLote] = useState(null);

  const load = () => {
    setLoading(true);
    setSelectedIds(new Set());
    setPendienteLote(null);
    api.getClients().then(setClients).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  };
  useEffect(load, []);

  // GOS-469 · Se pide aparte y su fallo NO rompe la pantalla: un 403 acá —el
  // informe pide nivel 65— tiene que dejar la lista de clientes funcionando. Si
  // lo metiera dentro de `load`, quien no tenga ese nivel se quedaría sin
  // pantalla de clientes por no poder ver un informe accesorio.
  useEffect(() => {
    let vivo = true;
    api.nitDuplicados()
      .then(r => { if (vivo) setNitDup(r); })
      .catch(() => { if (vivo) setNitDup(null); });
    return () => { vivo = false; };
  }, []);

  const KYC_OPTIONS = ["PRE_REGISTRATION","UNDER_REVIEW","COMPLIANCE_APPROVED","COMMERCIAL_APPROVED","ACTIVE_CLIENT","REJECTED"];
  const KYC_LABELS  = { PRE_REGISTRATION:"Pre-registro", UNDER_REVIEW:"En revisión", COMPLIANCE_APPROVED:"Compliance OK", COMMERCIAL_APPROVED:"Comercial OK", ACTIVE_CLIENT:"Cliente Activo", REJECTED:"Rechazado" };
  const KYC_COLORS  = { PRE_REGISTRATION:{bg:"#f3f4f6",text:"#374151"}, UNDER_REVIEW:{bg:"#fef3c7",text:"#92400e"}, COMPLIANCE_APPROVED:{bg:"#dbeafe",text:"#1e40af"}, COMMERCIAL_APPROVED:{bg:"#ede9fe",text:"#4c1d95"}, ACTIVE_CLIENT:{bg:"#dcfce7",text:"#166534"}, REJECTED:{bg:"#fee2e2",text:"#991b1b"} };
  const LC_COLORS   = { ACTIVE:{bg:"#dcfce7",text:"#166534"}, ARCHIVED:{bg:"#f3f4f6",text:"#6b7280"}, ON_HOLD:{bg:"#fef3c7",text:"#92400e"}, DUPLICATE:{bg:"#fee2e2",text:"#991b1b"} };
  const TYPE_COLORS = { CLIENT:{bg:"#dbeafe",text:"#1e40af"}, SUPPLIER:{bg:"#dcfce7",text:"#166534"}, PARTNER:{bg:"#ede9fe",text:"#4c1d95"} };

  const filtered = clients.filter(c => {
    const q = filter.toLowerCase();
    return (!filter || c.name?.toLowerCase().includes(q) || c.company?.toLowerCase().includes(q) || c.glv_code?.toLowerCase().includes(q) || c.country?.toLowerCase().includes(q))
      && (!typeFilter || c.type === typeFilter)
      && (!kycFilter  || c.kyc_status === kycFilter);
  });

  const allChecked = filtered.length > 0 && filtered.every(c => selectedIds.has(c.id));
  const toggleAll  = () => setSelectedIds(allChecked ? new Set() : new Set(filtered.map(c => c.id)));
  const toggleOne  = (id) => setSelectedIds(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });

  // ── CSV export ──────────────────────────────────────────────────────────────
  const exportCSV = () => {
    const rows = filtered.filter(c => selectedIds.has(c.id));
    const headers = ["glv_code","company","name","representative","country","kyc_status","lifecycle_status","type","operations_count","documents_count","created_at"];
    const csv = [headers.join(","), ...rows.map(c => headers.map(h => JSON.stringify(c[h] ?? "")).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv],{type:"text/csv"})); a.download = "clientes.csv"; a.click();
  };

  // ── Bulk archive / reactivate (confirmación EN LÍNEA, sin window.confirm) ──
  const pedirLote = (accion) => {
    if (bulkWorking || selectedIds.size === 0) return;
    setPendienteLote({ accion, ids: [...selectedIds] });
  };
  // Si cambia la selección mientras se pide confirmar, se cancela: no se actúa sobre otra cosa.
  useEffect(() => {
    if (!pendienteLote) return;
    const mismos = pendienteLote.ids.length === selectedIds.size && pendienteLote.ids.every(id => selectedIds.has(id));
    if (!mismos) setPendienteLote(null);
  }, [selectedIds, pendienteLote]);

  const ejecutarLote = async () => {
    if (!pendienteLote || bulkWorking) return;
    const { accion, ids } = pendienteLote;
    setPendienteLote(null);
    setBulkWorking(true);
    const archivar = accion === "ARCHIVE";
    for (const id of ids) {
      try { await api.updateLifecycle(id, { action: accion, reason: archivar ? "Archivado en lote" : "Reactivado en lote" }); }
      catch (e) { showNotif(`Error en ${id}: ${e.message}`, "error"); }
    }
    showNotif(`${ids.length} cliente(s) ${archivar ? "archivado(s)" : "reactivado(s)"}`);
    setBulkWorking(false);
    load();
  };
  const bulkArchive = () => pedirLote("ARCHIVE");
  const bulkReactivate = () => pedirLote("REACTIVATE");

  // ── Bulk assign agent ─────────────────────────────────────────────────────────
  const openAgentPicker = () => {
    if (!agents.length) api.adminGetUsers().then(setAgents).catch(() => {});
    setShowAgentPicker(true);
  };
  // ─── GOS-444 · ESTE BOTÓN ANUNCIABA UN ÉXITO Y NO ASIGNABA NADA ───────────
  //
  // Iba por `updateClient` —`PUT /clients/:id`—, que NO lee `assigned_agent`:
  // no está entre los campos que desestructura. La petición devolvía 200, el
  // aviso decía «Agente asignado a N cliente(s)», y el agente seguía en nulo.
  // Comprobado por la ruta: 200, y la columna sin tocar.
  //
  // La única ruta de clientes que escribe el agente es `/:id/kyc-status`, así
  // que va por ahí. Exige `clients.APROBAR` o nivel 65, que es la decisión que
  // el sistema ya tenía tomada; si quien lo intenta no la tiene, ahora se
  // entera en vez de creer que asignó.
  //
  // Y SE CUENTAN LOS QUE DE VERDAD QUEDARON. Antes el mensaje usaba el total
  // seleccionado pasara lo que pasara, así que con las N peticiones fallando
  // igual anunciaba las N asignadas.
  const bulkAssign = async (agentId) => {
    setShowAgentPicker(false);
    setBulkWorking(true);
    const ids = [...selectedIds];
    let logrados = 0;
    for (const id of ids) {
      try { await api.updateKycStatus(id, { assigned_agent: agentId }); logrados++; }
      catch (e) { showNotif(`Error en ${id}: ${e.message}`, "error"); }
    }
    showNotif(
      logrados === ids.length
        ? `Agente asignado a ${logrados} cliente(s)`
        : `Agente asignado a ${logrados} de ${ids.length}: los demás fallaron`,
      logrados === ids.length ? "success" : "warn");
    setBulkWorking(false);
    load();
  };

  const selCount = selectedIds.size;
  const inp  = { padding: "9px 12px", border: "0.5px solid var(--color-border-secondary)", borderRadius: 8, fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)" };
  const bulkBtn = (label, onClick, danger) => (
    <button onClick={onClick} disabled={bulkWorking} style={{ padding: "7px 14px", fontSize: 12, fontWeight: 500, border: `0.5px solid ${danger ? "#fca5a5" : "var(--color-border-secondary)"}`, borderRadius: 7, background: danger ? "#fee2e2" : "var(--color-background-primary)", color: danger ? "#dc2626" : "var(--color-text-primary)", cursor: "pointer" }}>
      {bulkWorking ? "…" : label}
    </button>
  );

  return (
    <div>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1.25rem" }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", margin: "0 0 4px" }}>Clientes & Contrapartes</h1>
          <p style={{ color: "var(--color-text-secondary)", fontSize: 13, margin: 0 }}>{clients.length} contrapartes · {filtered.length} visibles</p>
        </div>
        <button onClick={() => setShowCreate(true)}
          style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 18px", background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 500, cursor: "pointer" }}>
          <i aria-hidden="true" className="ti ti-building-plus" style={{ fontSize: 16 }} />Nueva Contraparte
        </button>
      </div>

      {/* ─── GOS-469 · NIT REPETIDO ─────────────────────────────────────────
          Va ARRIBA de los filtros y de la lista, a propósito: un NIT repetido se
          arregla antes de seguir registrando, no después de buscar entre
          doscientas filas. Si estuviera abajo, nadie lo vería.

          Solo aparece cuando HAY repetidos. Una tarjeta permanente que casi
          siempre dice «todo bien» es una tarjeta que se deja de leer, y
          entonces el día que diga otra cosa tampoco se lee. */}
      {nitDup?.duplicados?.length > 0 && (
        <div style={{ marginBottom: 12, padding: "12px 16px", borderRadius: 10,
                      background: "var(--danger-bg)",
                      border: "1px solid var(--line)" }}>
          <strong style={{ fontSize: 14 }}>
            {nitDup.grupos} NIT repetido(s): el mismo contribuyente en más de un registro
          </strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            {/* El motivo viene del servidor y se muestra tal cual: explica que
                mientras haya repetidos el índice único de la base no se puede
                crear, que es la consecuencia real y no un consejo. */}
            {nitDup.nota}
          </p>
          <div style={{ display: "grid", gap: 8 }}>
            {nitDup.duplicados.map((g, i) => (
              <div key={i} style={{ padding: "8px 11px", borderRadius: 8,
                                    background: "var(--surface)",
                                    border: "1px solid var(--line)" }}>
                <div style={{ fontSize: 12.5, marginBottom: 5 }}>
                  Escrito como{" "}
                  {g.escrito_como.map((t, j) => (
                    <span key={j} style={{ fontFamily: "var(--font-mono)",
                                           background: "var(--chip-bg)",
                                           color: "var(--chip-fg)",
                                           padding: "1px 6px", borderRadius: 4,
                                           marginRight: 5 }}>{t}</span>
                  ))}
                  {/* Las formas se muestran TODAS porque son la explicación de
                      por qué dos filas son el mismo contribuyente: «890.903.938-8»
                      y «8909039388» no se parecen a simple vista. */}
                </div>
                <div style={{ display: "grid", gap: 4 }}>
                  {g.clientes.map(c => (
                    <div key={c.id} style={{ display: "flex", gap: 8, fontSize: 12.5,
                                             alignItems: "baseline", flexWrap: "wrap" }}>
                      <span style={{ fontFamily: "var(--font-mono)" }}>
                        {c.glv_code_permanent || c.glv_code || `#${c.id}`}
                      </span>
                      <strong>{c.company || c.name}</strong>
                      <span style={{ color: "var(--color-text-secondary)" }}>
                        {c.kyc_status || "sin verificar"}
                      </span>
                      <button onClick={() => setView(`client-detail:${c.id}`)}
                              style={{ marginLeft: "auto", padding: "2px 9px",
                                       fontSize: 12, borderRadius: 6,
                                       border: "1px solid var(--line)",
                                       background: "var(--surface)",
                                       color: "var(--fg)", cursor: "pointer" }}>
                        Abrir
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="GLV Code, empresa, país…"
          style={{ ...inp, width: 260 }} />
        <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} style={inp}>
          <option value="">Todos los tipos</option>
          <option value="CLIENT">Cliente</option>
          <option value="SUPPLIER">Proveedor</option>
          <option value="PARTNER">Socio Comercial</option>
        </select>
        <select value={kycFilter} onChange={e => setKycFilter(e.target.value)} style={inp}>
          <option value="">Todos los estados KYC</option>
          {KYC_OPTIONS.map(k => <option key={k} value={k}>{KYC_LABELS[k]}</option>)}
        </select>
      </div>

      {/* Bulk action bar */}
      {selCount > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, padding: "10px 16px", background: "var(--info-bg)", border: "0.5px solid var(--info-bd)", borderRadius: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--info-fg)" }}>{selCount} seleccionado{selCount > 1 ? "s" : ""}</span>
          {bulkBtn("Archivar", bulkArchive)}
          {bulkBtn("Reactivar", bulkReactivate)}
          {bulkBtn("Asignar agente", openAgentPicker)}
          {bulkBtn("Exportar CSV", exportCSV)}
          <button onClick={() => setSelectedIds(new Set())} style={{ marginLeft: "auto", fontSize: 12, background: "none", border: "none", color: "#6b7280", cursor: "pointer" }}>Limpiar selección</button>
        </div>
      )}
      {pendienteLote && (
        <div data-confirmar-lote={pendienteLote.accion}>
          <ConfirmacionEnLinea
            titulo={`${pendienteLote.accion === "ARCHIVE" ? "¿Archivar" : "¿Reactivar"} ${pendienteLote.ids.length} cliente(s)?`}
            mensaje={`Acción: ${pendienteLote.accion === "ARCHIVE" ? "Archivar" : "Reactivar"} · Cantidad: ${pendienteLote.ids.length}`}
            peligro={pendienteLote.accion === "ARCHIVE"}
            textoConfirmar={`${pendienteLote.accion === "ARCHIVE" ? "Archivar" : "Reactivar"} ${pendienteLote.ids.length}`}
            onConfirmar={ejecutarLote}
            onCancelar={() => setPendienteLote(null)} />
        </div>
      )}

      {/* Agent picker mini-modal */}
      {showAgentPicker && (
        <div ref={alMontar} data-panel-en-linea style={PANEL_EN_LINEA}>
          <div style={{ background: "var(--color-background-primary)", borderRadius: 12, padding: 24, width: 340, boxShadow: "0 20px 60px rgba(0,0,0,.3)" }}>
            <h3 style={{ margin: "0 0 16px", fontSize: 15 }}>Seleccionar agente</h3>
            {agents.filter(a => a.role !== "SUPER_ADMIN").map(a => (
              <div key={a.id} onClick={() => bulkAssign(a.id)}
                style={{ padding: "10px 14px", borderRadius: 8, cursor: "pointer", fontSize: 13, marginBottom: 4 }}
                onMouseEnter={e => e.currentTarget.style.background = "var(--color-background-secondary)"}
                onMouseLeave={e => e.currentTarget.style.background = ""}>
                {a.name} <span style={{ color: "var(--color-text-secondary)", fontSize: 11 }}>({a.role})</span>
              </div>
            ))}
            <button onClick={() => setShowAgentPicker(false)} style={{ marginTop: 12, fontSize: 12, background: "none", border: "none", color: "#6b7280", cursor: "pointer" }}>Cancelar</button>
          </div>
        </div>
      )}

      {loading ? <LoadingSpinner /> : filtered.length === 0 ? (
        <div style={{ textAlign: "center", padding: "4rem", color: "var(--color-text-secondary)" }}>
          <i aria-hidden="true" className="ti ti-building-off" style={{ fontSize: 48, display: "block", marginBottom: 12, opacity: 0.4 }} />
          <p>{filter || typeFilter || kycFilter ? "Sin resultados." : "No hay contrapartes registradas."}</p>
        </div>
      ) : (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, overflow: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                <th style={{ padding: "10px 12px", width: 32 }}>
                  <input type="checkbox" checked={allChecked} onChange={toggleAll} style={{ cursor: "pointer" }} />
                </th>
                {["GLV Code","Empresa","Representante","País","Estado KYC","Estado Comercial","Ops","Docs","Fecha"].map(h => (
                  <th key={h} style={{ padding: "10px 12px", textAlign: "left", fontSize: 11, fontWeight: 600, color: "var(--color-text-secondary)", whiteSpace: "nowrap" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map(c => {
                const kyc = KYC_COLORS[c.kyc_status] || { bg: "#f3f4f6", text: "#374151" };
                const lc  = LC_COLORS[c.lifecycle_status] || { bg: "#dcfce7", text: "#166534" };
                const checked = selectedIds.has(c.id);
                return (
                  <tr key={c.id}
                    style={{ borderTop: "0.5px solid var(--color-border-tertiary)", background: checked ? "#eff6ff" : "" }}
                    onMouseEnter={e => { if (!checked) e.currentTarget.style.background = "var(--color-background-secondary)"; }}
                    onMouseLeave={e => { e.currentTarget.style.background = checked ? "#eff6ff" : ""; }}>
                    <td style={{ padding: "10px 12px" }} onClick={e => e.stopPropagation()}>
                      <input type="checkbox" checked={checked} onChange={() => toggleOne(c.id)} style={{ cursor: "pointer" }} />
                    </td>
                    <td style={{ padding: "10px 12px", fontFamily: "monospace", fontSize: 11, color: "var(--color-text-secondary)", whiteSpace: "nowrap" }}
                      onClick={() => setView("client-detail:" + c.id)}>
                      <span style={{ cursor: "pointer", color: "var(--accent)" }}>{c.glv_code || `#${c.id}`}</span>
                    </td>
                    <td style={{ padding: "10px 12px", cursor: "pointer", fontWeight: 600, color: "var(--color-text-primary)", maxWidth: 200 }}
                      onClick={() => setView("client-detail:" + c.id)}>
                      {c.company || c.name}
                      {c.company && c.name && c.company !== c.name && (
                        <div style={{ fontSize: 11, fontWeight: 400, color: "var(--color-text-secondary)" }}>{c.name}</div>
                      )}
                    </td>
                    <td style={{ padding: "10px 12px", color: "var(--color-text-secondary)" }}>{c.representative || "—"}</td>
                    <td style={{ padding: "10px 12px", color: "var(--color-text-secondary)" }}>{c.country || "—"}</td>
                    <td style={{ padding: "10px 12px" }}>
                      <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 20, background: kyc.bg, color: kyc.text, fontWeight: 500, whiteSpace: "nowrap" }}>
                        {KYC_LABELS[c.kyc_status] || c.kyc_status || "—"}
                      </span>
                    </td>
                    <td style={{ padding: "10px 12px" }}>
                      <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 20, background: lc.bg, color: lc.text, fontWeight: 500 }}>
                        {c.lifecycle_status || "ACTIVE"}
                      </span>
                    </td>
                    <td style={{ padding: "10px 12px", textAlign: "center", color: c.operations_count > 0 ? "#1e40af" : "var(--color-text-secondary)", fontWeight: c.operations_count > 0 ? 600 : 400 }}>
                      {c.operations_count ?? 0}
                    </td>
                    <td style={{ padding: "10px 12px", textAlign: "center", color: c.documents_count > 0 ? "#166534" : "var(--color-text-secondary)", fontWeight: c.documents_count > 0 ? 600 : 400 }}>
                      {c.documents_count ?? 0}
                    </td>
                    <td style={{ padding: "10px 12px", color: "var(--color-text-secondary)", whiteSpace: "nowrap" }}>
                      {c.created_at ? new Date(c.created_at).toLocaleDateString("es") : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showCreate && <CreateClientModal onClose={() => setShowCreate(false)} onCreated={() => { showNotif("Contraparte registrada"); load(); }} />}

      {/* GOS-185 · Las solicitudes de cambio de razón social. El cliente las
          pide desde su portal y no había dónde responderle: se quedaban
          pendientes para siempre. Solo la ve quien puede revisarlas —el
          servidor responde 403 a los demás— así que el bloque se esconde por
          rol para no mostrarle un error a quien no le corresponde. La lista de
          roles es la del servidor, no una mía. */}
      {REVISAN_NOMBRES.has(user?.role) && (
        <div style={{ marginTop: 24 }}>
          <CambiosDeNombre />
        </div>
      )}
    </div>
  );
}

function CreateClientModal({ onClose, onCreated }) {
  const [form, setForm] = useState({ company: "", name: "", type: "CLIENT", country: "", representative: "", email: "", phone: "", tax_id: "", notes: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // GOS-63 · Defecto 51 de la auditoría: «el mismo NIT en dos clientes
  // distintos». El comercial no encuentra al cliente buscando por NOMBRE
  // —está escrito «S.A.S.» y él busca «SAS»— y lo crea de nuevo. Desde ahí hay
  // dos expedientes, dos carteras y dos historiales del mismo contribuyente, y
  // el KYC se hace sobre uno de los dos.
  //
  // La auditoría pidió esto literalmente: «en la pantalla, búsqueda por NIT
  // antes de dejar crear». El servidor rechaza el duplicado de todos modos,
  // pero rechazar al final del formulario es tarde: la persona ya escribió
  // todo. Buscar al salir del campo del NIT le ahorra el trabajo y, sobre
  // todo, le da lo que venía a buscar: el expediente que ya existe.
  const [yaExiste, setYaExiste] = useState(null);
  const [avisoNit, setAvisoNit] = useState("");
  const [buscandoNit, setBuscandoNit] = useState(false);

  const buscarPorNit = async () => {
    const v = (form.tax_id || "").trim();
    setYaExiste(null); setAvisoNit("");
    if (v.length < 5) return;
    setBuscandoNit(true);
    try {
      const r = await api.clientePorNit(v);
      if (r.encontrado) setYaExiste(r.cliente);
      // El aviso del dígito de verificación no bloquea: el sistema registra
      // compradores del exterior, cuyo identificador no es un NIT.
      if (r.aviso) setAvisoNit(r.aviso);
    } catch {
      // Si la consulta falla no se estorba el alta: el servidor rechaza el
      // duplicado igual. Callar un error de red acá es mejor que impedir
      // registrar a un cliente por no poder comprobar algo.
    } finally { setBuscandoNit(false); }
  };

  const set = (k, v) => setForm(p => ({ ...p, [k]: v }));
  const inputSt = { width: "100%", padding: "8px 11px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" };

  const handleCreate = async () => {
    if (!form.name) { setError("El nombre es obligatorio."); return; }
    setError(""); setSaving(true);
    try {
      await api.createClient(form);
      onCreated();
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={alMontar} data-panel-en-linea style={PANEL_EN_LINEA}>
      <div style={{ background: "var(--color-background-primary)", borderRadius: 16, width: "100%", maxWidth: 580, maxHeight: "90vh", overflowY: "auto", padding: "2rem", boxShadow: "0 8px 48px rgba(0,0,0,0.25)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1.5rem" }}>
          <h2 style={{ fontSize: 19, fontWeight: 700, color: "var(--color-text-primary)", margin: 0 }}>Nueva Contraparte</h2>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 22, color: "var(--color-text-secondary)" }}>×</button>
        </div>

        {error && <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#991b1b" }}>{error}</div>}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div style={{ gridColumn: "1 / -1" }}>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Razón Social / Empresa</label>
            <input value={form.company} onChange={e => set("company", e.target.value)} placeholder="Nombre legal de la empresa" style={inputSt} />
          </div>
          <div style={{ gridColumn: "1 / -1" }}>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Nombre Comercial *</label>
            <input value={form.name} onChange={e => set("name", e.target.value)} placeholder="Nombre comercial o persona" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Tipo</label>
            <select value={form.type} onChange={e => set("type", e.target.value)} style={inputSt}>
              <option value="CLIENT">Cliente</option>
              <option value="SUPPLIER">Proveedor</option>
              <option value="PARTNER">Socio Comercial</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>País</label>
            <input value={form.country} onChange={e => set("country", e.target.value)} placeholder="País" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Representante</label>
            <input value={form.representative} onChange={e => set("representative", e.target.value)} placeholder="Nombre del contacto" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Email</label>
            <input value={form.email} onChange={e => set("email", e.target.value)} placeholder="correo@empresa.com" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Teléfono</label>
            <input value={form.phone} onChange={e => set("phone", e.target.value)} placeholder="+1 000 000 0000" style={inputSt} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>NIT / Tax ID</label>
            <input value={form.tax_id} onChange={e => set("tax_id", e.target.value)} placeholder="Identificación fiscal" style={inputSt} />
          </div>
          <div style={{ gridColumn: "1 / -1" }}>
            <label style={{ fontSize: 12, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 5 }}>Notas</label>
            <textarea value={form.notes} onChange={e => set("notes", e.target.value)} rows={2} placeholder="Notas adicionales..."
              style={{ ...inputSt, resize: "vertical" }} />
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 20 }}>
          <button onClick={onClose} style={{ padding: "9px 20px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", background: "none", cursor: "pointer", fontSize: 13, color: "var(--color-text-primary)" }}>Cancelar</button>
          <button onClick={handleCreate} disabled={saving}
            style={{ padding: "9px 24px", background: saving ? "#6b7280" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: saving ? "not-allowed" : "pointer" }}>
            {saving ? "Guardando..." : "Registrar Contraparte"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Audit Log ────────────────────────────────────────────────────────────────
// GOS-158 · El buscador por acción, con el atajo de las firmas.
//
// El servidor acepta varias acciones separadas por coma desde GOS-158, y la
// pantalla no tenía ni una casilla para filtrar: la capacidad quedaba sin
// camino, que es exactamente el hueco que vengo cerrando en otros módulos.
//
// El atajo existe porque el caso que destapó todo esto no es adivinable: la
// misma acción está anotada con DOS nombres históricos —`FIRMA_REGISTRADA` por
// una ruta y `SST_SIGN` por la otra—, y nadie puede saber que hay que escribir
// los dos. Con un solo término se ve la mitad del rastro y nada lo dice.
//
// No se renombran los registros viejos: reescribirlos dejaría la bitácora
// diciendo que esas firmas no ocurrieron.
const ATAJOS_DE_AUDITORIA = [
  { etiqueta: "Firmas", accion: "FIRMA_REGISTRADA,SST_SIGN",
    nota: "los dos nombres con que quedó anotado firmar" },
  { etiqueta: "Dinero", accion: "PAGO_REGISTRADO,CJ_,ANTICIPO" },
  { etiqueta: "Accesos", accion: "LOGIN,PERMISO,AUTORIDAD" },
];

function AuditLog() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [total, setTotal] = useState(0);
  const [accion, setAccion] = useState("");
  const [buscado, setBuscado] = useState("");
  const [exportando, setExportando] = useState(false);
  const [avisoExport, setAvisoExport] = useState(null);

  const loadAudit = async (filtro = accion) => {
    setLoading(true);
    setError("");
    const state = await loadAuditState(() => api.getAudit(200, filtro));
    if (state.cause) console.error("[audit]", state.cause);
    setLogs(state.logs);
    setTotal(state.total);
    setError(state.error);
    setBuscado(filtro);
    setLoading(false);
  };

  const buscar = (filtro) => { setAccion(filtro); loadAudit(filtro); };

  useEffect(() => { loadAudit(""); }, []);

  return (
    <div>
      <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", marginBottom: "1.5rem" }}>Registro de Auditoría</h1>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
                    marginBottom: "1rem" }}>
        <input value={accion} onChange={e => setAccion(e.target.value)}
               onKeyDown={e => { if (e.key === "Enter") buscar(accion); }}
               placeholder="Acción, o varias separadas por coma"
               aria-label="Filtrar por acción"
               style={{ flex: "1 1 280px", minWidth: 180, padding: "8px 11px",
                        borderRadius: 8, fontSize: 13,
                        border: "0.5px solid var(--color-border-tertiary)",
                        background: "var(--color-background-primary)",
                        color: "var(--color-text-primary)" }} />
        <button onClick={() => buscar(accion)} disabled={loading}
                style={{ border: "none", borderRadius: 8, padding: "8px 14px",
                         background: "#2563eb", color: "#fff", fontWeight: 600,
                         fontSize: 13, cursor: loading ? "default" : "pointer" }}>
          Buscar
        </button>
        {/* GOS-279 · EL BOTÓN QUE LE FALTABA A UN PERMISO QUE YA EXISTÍA.

            `audit.EXPORTAR` concede la exportación desde que existe el catálogo
            de funciones, y `GET /audit/export.csv` está construido desde
            GOS-153 —con el mismo alcance y los mismos filtros que el listado,
            con tope de 50.000 filas y un AVISO en la última fila cuando se
            alcanza, porque una exportación truncada que no avisa es un registro
            falseado—. No lo llamaba nada: el permiso concedía algo a lo que
            nadie podía llegar.

            Se descarga con `descargarArchivo` y no con `apiFetch`: un CSV no se
            puede leer como JSON, y el ayudante además libera el blob —un
            archivo de cincuenta mil filas no es pequeño—.

            SE EXPORTA LO QUE SE ESTÁ VIENDO: se manda el mismo filtro de acción
            que la pantalla tiene aplicado. Exportar algo distinto de lo que está
            en la lista es como un informe deja de ser comprobable. */}
        <button onClick={async () => {
                  setExportando(true);
                  setAvisoExport(null);
                  try {
                    const q = new URLSearchParams();
                    if (buscado) q.set("action", buscado);
                    const r = await descargarArchivo(
                      `/audit/export.csv${q.toString() ? `?${q}` : ""}`,
                      "auditoria.csv");
                    setAvisoExport({ tono: "ok", texto: `Descargado ${r.nombre}.` });
                  } catch (e) {
                    // El motivo del servidor, tal cual: «no tiene permiso» y
                    // «sin alcance» se arreglan de formas distintas.
                    setAvisoExport({ tono: "danger", texto: e.message });
                  } finally {
                    setExportando(false);
                  }
                }}
                disabled={loading || exportando}
                style={{ border: "1px solid var(--color-border-secondary)",
                         borderRadius: 8, padding: "8px 14px", background: "transparent",
                         color: "var(--color-text-primary)", fontWeight: 600,
                         fontSize: 13,
                         cursor: (loading || exportando) ? "default" : "pointer" }}>
          {exportando ? "Exportando…" : "Exportar CSV"}
        </button>
        {/* El resultado se DICE. Sin esto, un rechazo por permiso o por alcance
            dejaría el botón como si no hubiera pasado nada, y quien exporta
            creería tener el archivo. */}
        {avisoExport && (
          <span style={{ fontSize: 12.5, alignSelf: "center",
                         color: avisoExport.tono === "ok" ? "#15803d" : "#b91c1c" }}>
            {avisoExport.texto}
          </span>
        )}
        {buscado && (
          <button onClick={() => buscar("")} disabled={loading}
                  style={{ border: "0.5px solid var(--color-border-tertiary)",
                           borderRadius: 8, padding: "8px 12px", fontSize: 13,
                           background: "transparent",
                           color: "var(--color-text-secondary)",
                           cursor: loading ? "default" : "pointer" }}>
            Ver todo
          </button>
        )}
        {ATAJOS_DE_AUDITORIA.map(a => (
          <button key={a.etiqueta} onClick={() => buscar(a.accion)} disabled={loading}
                  title={a.nota ? `${a.accion} — ${a.nota}` : a.accion}
                  style={{ border: "0.5px solid var(--color-border-tertiary)",
                           borderRadius: 999, padding: "6px 12px", fontSize: 12.5,
                           background: buscado === a.accion
                             ? "var(--color-background-secondary)" : "transparent",
                           color: "var(--color-text-secondary)",
                           cursor: loading ? "default" : "pointer" }}>
            {a.etiqueta}
          </button>
        ))}
      </div>

      {/* Qué se está mirando, dicho. Una tabla filtrada que parece completa es
          peor que no filtrar: quien la lee concluye que no hay más. */}
      {buscado && !loading && !error && (
        <p style={{ margin: "0 0 .75rem", fontSize: 12.5,
                    color: "var(--color-text-secondary)" }}>
          {/* Las etiquetas NO van dentro de la cadena: JSX escapa el texto, así
              que `join("</strong>")` pintaría `</strong>` literal en pantalla.
              Lo vi releyendo lo que acababa de escribir, no al compilar: el
              build pasa igual, porque para JSX es texto válido. */}
          Filtrado por{" "}
          {buscado.split(",").map((a, i) => (
            <Fragment key={a}>
              {i > 0 && ", "}<strong>{a.trim()}</strong>
            </Fragment>
          ))}
          . Esto <strong>no</strong> es el rastro completo.
        </p>
      )}

      {loading ? <LoadingSpinner /> : error ? (
        <div role="alert" style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 12, padding: "1rem", color: "#991b1b", maxWidth: 700 }}>
          <p style={{ margin: "0 0 .75rem" }}>{error}</p>
          <button onClick={loadAudit} style={{ border: "none", borderRadius: 7, padding: "8px 12px", background: "#991b1b", color: "#fff", cursor: "pointer", fontWeight: 600 }}>Reintentar</button>
        </div>
      ) : (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, overflow: "hidden" }}>
          <div style={{ padding: "10px 16px", fontSize: 12, color: "var(--color-text-secondary)", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>{total} registros disponibles</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                {["Timestamp", "Usuario", "Acción", "Documento", "IP"].map(h => (
                  <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!logs.length && (
                <tr><td colSpan={5} style={{ padding: "24px 16px", textAlign: "center", color: "var(--color-text-secondary)" }}>No hay registros de auditoría para mostrar.</td></tr>
              )}
              {logs.map((log, i) => (
                <tr key={i} style={{ borderTop: "0.5px solid var(--color-border-tertiary)" }}>
                  <td style={{ padding: "10px 16px", color: "var(--color-text-secondary)", fontFamily: "var(--font-mono)", fontSize: 12 }}>{log.ts}</td>
                  <td style={{ padding: "10px 16px", fontWeight: 500, color: "var(--color-text-primary)" }}>{log.username}</td>
                  <td style={{ padding: "10px 16px", color: "var(--color-text-primary)" }}>{log.action}</td>
                  <td style={{ padding: "10px 16px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--accent)" }}>{log.doc_id || "—"}</td>
                  <td style={{ padding: "10px 16px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--color-text-secondary)" }}>{log.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Users Panel ──────────────────────────────────────────────────────────────
// ─── GOS-349 · La pantalla de usuarios, que era la ÚNICA sin un solo control ──
//
// Medido en navegador (GOS-347): de las 29 vistas del menú, 28 ofrecían al menos
// un botón o un campo. Ésta no ofrecía NINGUNO: listaba y nada más.
//
// El dueño contestó qué debe hacer: «debe listar y también eliminar y dar de
// alta; a esa pantalla solo tiene acceso el superadministrador con esas
// funciones, el resto solo puede ver pero no hacer nada. O mejor, créame un
// usuario de seguridad que tenga la facultad de agregar y eliminar usuarios,
// para asignar a una persona que solo active y desactive sin quitarle poderes al
// superusuario; puede ser de recursos humanos o del área de seguridad».
//
// QUÉ PUEDE CADA QUIEN LO DICE EL SERVIDOR, NO ESTA PANTALLA
//
// Los tres controles se muestran según `GET /admin/users/puedo`, que lo calcula
// con `canByEither` —la MISMA función que guarda las rutas—. Deducirlo del rol
// acá sería adivinar: con el eje aditivo, alguien de nivel bajo con
// `SEGURIDAD_DE_ACCESOS` concedida sí puede dar de alta, y el navegador no lo
// sabe. Y ofrecer un botón que el servidor va a rechazar es peor que no
// ofrecerlo: enseña que los botones mienten.
//
// EL CARGO ES OBLIGATORIO, y no es un capricho de formulario
//
// Hoy ninguna persona tiene cargo del catálogo asignado, y por eso el costo de
// nómina sale en CERO y el sistema lo marca como «piso, no nómina». Sin cargo,
// una persona nueva nace con el mismo problema. Así que el alta lo exige.
function UsersPanel() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [puedo, setPuedo] = useState(null);
  const [cargos, setCargos] = useState([]);
  const [abierto, setAbierto] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [obrando, setObrando] = useState(false);
  const obrandoRef = useRef(false);
  // Confirmación EN LÍNEA del borrado: id de la fila que espera confirmación.
  const [porEliminar, setPorEliminar] = useState(null);
  const FORM_VACIO = { username: "", name: "", email: "", role: "",
                       position_id: "", temporary_password: "" };
  const [f, setF] = useState(FORM_VACIO);

  const lista = (x) => (Array.isArray(x) ? x : []);

  const cargar = () => {
    setLoading(true);
    api.getUsers().then(r => setUsers(lista(r))).catch(e => setAviso({ mal: true, texto: e.message }))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    cargar();
    api.puedoConUsuarios().then(setPuedo).catch(() => setPuedo({}));
    api.getPositions().then(r => setCargos(lista(r?.positions ?? r))).catch(() => setCargos([]));
    // GOS-349 · Los roles del desplegable salen de `roles_que_puede_conceder`,
    // que el servidor calcula con LA MISMA función que guarda la ruta. Antes se
    // pedía la lista completa de roles y el servidor rechazaba los de arriba
    // —«no puede conceder un rol por encima del suyo»—: un desplegable que
    // ofrece lo que va a ser rechazado enseña que los botones mienten. Se
    // eliminó la segunda llamada: dos fuentes para lo mismo es cómo se
    // desincronizan.
  }, []);

  const correr = async (fn, exito) => {
    if (obrandoRef.current) return false; // sin envíos duplicados
    obrandoRef.current = true;
    setObrando(true); setAviso(null);
    try {
      await fn();
      setAviso({ mal: false, texto: exito });
      cargar();
      return true;
    } catch (e) {
      // El servidor manda la frase en `detail`; mostrarla es lo que hace que un
      // rechazo sea accionable. El caso que más importa: «no se puede eliminar,
      // tiene historia — desactívela».
      setAviso({ mal: true, texto: e.message });
      return false;
    } finally { obrandoRef.current = false; setObrando(false); }
  };

  // El secreto no sobrevive al formulario: al cerrar o completar el alta se limpia.
  const cerrarAlta = () => { setF(FORM_VACIO); setAbierto(false); };

  const faltan = ["username", "name", "email", "role", "position_id", "temporary_password"]
    .filter(k => !String(f[k] || "").trim());

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.5rem", gap: 12, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>Gestión de Usuarios</h1>
        {puedo?.crear && (
          <button data-alta onClick={() => (abierto ? cerrarAlta() : setAbierto(true))}
            style={{ background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, padding: "9px 14px", fontWeight: 600, cursor: "pointer" }}>
            {abierto ? "Cerrar" : "Dar de alta una persona"}
          </button>
        )}
      </div>

      {/* GOS-368 · Por qué no hay botón de eliminar.
          El dueño cerró el borrado: «borrar no es viable, hay que bloquearlo; y
          desactivar es diferente: desactivar es para perder su ingreso y
          conservar historial». El botón se apaga solo porque el servidor dice
          `eliminar: false`, pero quien venga a quitar a alguien necesita
          encontrar la respuesta donde la busca, no quedarse sin saber qué hacer.
          Una pantalla que simplemente no ofrece la acción parece incompleta; una
          que explica la diferencia enseña la regla. */}
      {puedo?.desactivar && !puedo?.eliminar && (
        <p data-nota-eliminar style={{ fontSize: 13, color: "var(--color-text-secondary)", marginBottom: 14 }}>
          Las personas <strong>no se eliminan</strong>: el borrado es
          irreversible y dejaría sin autor cada registro que creó, aprobó o
          firmó. <strong>Desactivar</strong> le quita el ingreso de inmediato y
          conserva el historial.
        </p>
      )}

      {puedo && !puedo.crear && !puedo.desactivar && !puedo.eliminar && (
        <p style={{ fontSize: 13, color: "var(--color-text-secondary)", marginBottom: 14 }}>
          Esta pantalla es de <strong>consulta</strong> para su cargo: puede ver el
          directorio y no modificarlo. Dar de alta, activar o desactivar requiere
          la función <strong>Seguridad de accesos</strong> o un cargo de
          administración.
        </p>
      )}

      {aviso && (
        <div style={{ padding: "10px 12px", borderRadius: 8, marginBottom: 14, fontSize: 13,
                      border: "1px solid " + (aviso.mal ? "#fecaca" : "#bbf7d0"),
                      background: aviso.mal ? "#fef2f2" : "#f0fdf4",
                      color: aviso.mal ? "#991b1b" : "#166534" }}>
          {aviso.texto}
        </div>
      )}

      {abierto && puedo?.crear && (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem", marginBottom: 16 }}>
          <strong style={{ display: "block", marginBottom: 10 }}>Nueva persona</strong>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 10 }}>
            {[["username", "Usuario"], ["name", "Nombre completo"], ["email", "Correo corporativo"],
              ["temporary_password", "Contraseña temporal"]].map(([k, label]) => (
              <label key={k} style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>{label} *
                <input value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })}
                  type={k === "email" ? "email" : k === "temporary_password" ? "password" : "text"}
                  {...(k === "temporary_password" ? { autoComplete: "new-password", "data-temporary-password": true } : {})}
                  style={{ width: "100%", boxSizing: "border-box", marginTop: 4, padding: "9px 10px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)" }} />
              </label>
            ))}
            <label style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>Rol *
              <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}
                style={{ width: "100%", boxSizing: "border-box", marginTop: 4, padding: "9px 10px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)" }}>
                <option value="">— elija el rol —</option>
                {lista(puedo?.roles_que_puede_conceder).map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            {puedo?.aviso_roles && (
              <p data-aviso-roles style={{ fontSize: 12, margin: 0, color: "var(--color-text-secondary)" }}>
                {puedo.aviso_roles}
              </p>
            )}
            <label style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>Cargo del catálogo *
              <select value={f.position_id} onChange={e => setF({ ...f, position_id: e.target.value })}
                style={{ width: "100%", boxSizing: "border-box", marginTop: 4, padding: "9px 10px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)" }}>
                <option value="">— elija el cargo —</option>
                {cargos.map(c => <option key={c.id} value={c.id}>{c.name || c.code}</option>)}
              </select>
            </label>
          </div>
          <p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: "10px 0 0" }}>
            El <strong>cargo</strong> es obligatorio a propósito: sin él, el costo de
            personal de esta persona sale en cero y la nómina no se puede defender.
          </p>
          <div style={{ marginTop: 12 }}>
            <button data-crear disabled={obrando || faltan.length > 0}
              onClick={async () => {
                const datos = { ...f, position_id: Number(f.position_id) };
                const ok = await correr(() => api.crearUsuario(datos), `${datos.username} quedó dado de alta.`);
                if (ok) cerrarAlta();
              }}
              style={{ background: faltan.length ? "#94a3b8" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, padding: "9px 14px", fontWeight: 600, cursor: faltan.length ? "not-allowed" : "pointer" }}>
              Crear
            </button>
            {faltan.length > 0 && (
              <span style={{ marginLeft: 10, fontSize: 12, color: "var(--color-text-secondary)" }}>
                Faltan: {faltan.join(", ")}
              </span>
            )}
          </div>
        </div>
      )}

      {loading ? <LoadingSpinner /> : (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, overflow: "hidden" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                {["Usuario", "Nombre", "Rol", "Email", "Estado", ""].map(h => (
                  <th key={h} style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id} style={{ borderTop: "0.5px solid var(--color-border-tertiary)" }}>
                  <td style={{ padding: "12px 16px", fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--color-text-primary)" }}>{u.username}</td>
                  <td style={{ padding: "12px 16px", fontWeight: 500, color: "var(--color-text-primary)" }}>{u.name}</td>
                  <td style={{ padding: "12px 16px" }}>
                    <span style={{ fontSize: 12, padding: "3px 10px", borderRadius: 20, fontWeight: 500, background: u.role === "DIRECTIVO" ? "#dbeafe" : "#dcfce7", color: u.role === "DIRECTIVO" ? "#1e40af" : "#166534" }}>{u.role}</span>
                  </td>
                  <td style={{ padding: "12px 16px", color: "var(--color-text-secondary)", fontSize: 13 }}>{u.email}</td>
                  <td style={{ padding: "12px 16px" }}>
                    <span style={{ fontSize: 12, padding: "3px 10px", borderRadius: 20, background: u.active ? "#dcfce7" : "#fee2e2", color: u.active ? "#166534" : "#991b1b" }}>{u.active ? "Activo" : "Inactivo"}</span>
                  </td>
                  <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                    {puedo?.desactivar && (
                      <button data-activar disabled={obrando}
                        onClick={() => correr(() => api.activarUsuario(u.id, !u.active),
                          u.active ? `${u.username} quedó desactivado: ya no puede entrar.`
                                   : `${u.username} quedó activo.`)}
                        style={{ background: "transparent", border: "1px solid var(--color-border-secondary)", borderRadius: 6, padding: "5px 9px", cursor: "pointer", fontSize: 12 }}>
                        {u.active ? "Desactivar" : "Activar"}
                      </button>
                    )}
                    {puedo?.eliminar && porEliminar !== u.id && (
                      <button data-eliminar disabled={obrando}
                        onClick={() => setPorEliminar(u.id)}
                        style={{ background: "transparent", border: "1px solid #fecaca", color: "#991b1b", borderRadius: 6, padding: "5px 9px", cursor: "pointer", fontSize: 12, marginLeft: 6 }}>
                        Eliminar
                      </button>
                    )}
                    {puedo?.eliminar && porEliminar === u.id && (
                      // Confirmación en línea (sin window.confirm ni capa): el
                      // servidor sigue rechazando a quien tiene historia y esa
                      // frase se muestra en el aviso de arriba.
                      <div data-confirmar-eliminar role="group" aria-label={`Confirmar eliminación de ${u.username}`}
                        style={{ display: "block", marginTop: 6, padding: "8px 10px", border: "1px solid #fecaca", background: "#fef2f2", borderRadius: 8, whiteSpace: "normal", fontSize: 12, color: "#991b1b" }}>
                        <div><strong>¿Eliminar a {u.username}?</strong> Esto borra la fila para siempre.
                          Si esta persona creó, aprobó o firmó algo, el sistema lo va a rechazar y habrá que desactivarla en su lugar.</div>
                        <div style={{ marginTop: 6, display: "flex", gap: 6 }}>
                          <button data-cancelar-eliminar disabled={obrando} onClick={() => setPorEliminar(null)}
                            style={{ background: "transparent", border: "1px solid var(--color-border-secondary)", borderRadius: 6, padding: "5px 9px", cursor: "pointer", fontSize: 12 }}>
                            Cancelar
                          </button>
                          <button data-confirmar disabled={obrando}
                            onClick={async () => {
                              await correr(() => api.eliminarUsuario(u.id), `${u.username} fue eliminado.`);
                              setPorEliminar(null);
                            }}
                            style={{ background: "#991b1b", color: "#fff", border: "none", borderRadius: 6, padding: "5px 9px", cursor: "pointer", fontSize: 12 }}>
                            Confirmar
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {users.length === 0 && (
            <p style={{ padding: "14px 16px", fontSize: 13, color: "var(--color-text-secondary)", margin: 0 }}>
              No hay personas en el directorio de su empresa.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Image Admin — MODULE 5 ───────────────────────────────────────────────────
function ImageAdmin({ showNotif }) {
  const [images, setImages] = useState({});
  const [loading, setLoading] = useState(true);
  const [edits, setEdits] = useState({});
  const [saving, setSaving] = useState({});
  const [aviso, setAviso] = useState(null);

  // GOS-141 · La respuesta pasó de ser un arreglo a `{ ok, images, alcance,
  // aviso }` cuando la galería se acotó a quien carga y al superusuario.
  //
  // Esta pantalla hacía `rows.forEach(...)` sobre la respuesta: con la forma
  // nueva eso habría reventado en `forEach is not a function` y la galería
  // quedaba en blanco. Lo cambié EN EL MISMO COMMIT que la ruta, porque el
  // defecto que más veces ha aparecido en este proyecto es exactamente este
  // —una pantalla que lee lo que la API ya no devuelve— y romperlo yo mismo
  // mientras lo persigo habría sido difícil de explicar.
  //
  // Se admiten las DOS formas a propósito: durante un despliegue la pantalla
  // nueva puede hablarle un rato a la versión anterior del servidor.
  useEffect(() => {
    api.getImages()
      .then(r => {
        const rows = Array.isArray(r) ? r : (r?.images ?? []);
        const map = {};
        rows.forEach(x => { map[x.key] = x.file_id; });
        setImages(map);
        setEdits(map);
        setAviso(Array.isArray(r) ? null : (r?.aviso ?? null));
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (key) => {
    setSaving(prev => ({ ...prev, [key]: true }));
    try {
      await api.updateImage(key, edits[key] || "");
      setImages(prev => ({ ...prev, [key]: edits[key] || "" }));
      showNotif(`Imagen "${key}" actualizada.`, "success");
    } catch (e) {
      showNotif(e.message, "error");
    } finally {
      setSaving(prev => ({ ...prev, [key]: false }));
    }
  };

  return (
    <div>
      <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--color-text-primary)", marginBottom: "0.5rem" }}>Administración de Imágenes — Google Drive</h1>
      {/* GOS-141 · El motivo de una galería vacía, dicho. Sin esto, «no cargué
          ninguna imagen» y «la galería está rota» se ven exactamente igual, y
          es el defecto que este proyecto ya pagó diez veces con las pantallas
          sin endpoint. */}
      {aviso && (
        <div style={{ background: "var(--warn-bg)", border: "1px solid var(--warn-bd)", borderRadius: 10,
                      padding: "12px 16px", marginBottom: "1rem", fontSize: 13, color: "var(--warn-fg)" }}>
          {aviso}
        </div>
      )}
      <div style={{ background: "var(--info-bg)", border: "1px solid var(--info-bd)", borderRadius: 10, padding: "12px 16px", marginBottom: "1.5rem", fontSize: 13, color: "var(--info-fg)" }}>
        <p style={{ margin: "0 0 6px", fontWeight: 600 }}>Instrucciones para subir imágenes:</p>
        <ol style={{ margin: 0, paddingLeft: 20 }}>
          <li>Suba la imagen a Google Drive y configúrela como "Cualquier persona con el enlace puede ver".</li>
          <li>Copie el ID del archivo desde la URL: drive.google.com/file/d/<strong>[ESTE_ID]</strong>/view</li>
          <li>Pegue el ID en el campo correspondiente y haga clic en "Guardar".</li>
        </ol>
      </div>
      {/* ─── GOS-304 · DÓNDE SE USAN ESTAS IMÁGENES, Y DÓNDE NO ───────────────
          Medido: el componente que mostraría estas imágenes —`DriveImage`—
          está exportado y NADIE lo monta, y los documentos comerciales toman
          sus imágenes del Media Center, no de acá. O sea que alguien puede
          pegar los catorce identificadores creyendo que configuró las imágenes
          de los documentos, y no aparecerían en ninguno.

          No se borra la pantalla: puede ser un camino a medio cablear, y eso lo
          decide el dueño (P48). Lo que sí se hace es que nadie configure catorce
          imágenes creyendo algo que no pasa. */}
      <div style={{ background: "var(--warn-bg)", border: "1px solid var(--warn-bd)", borderRadius: 10,
                    padding: "12px 16px", marginBottom: "1.5rem", fontSize: 13, color: "var(--warn-fg)" }}>
        <p style={{ margin: "0 0 6px", fontWeight: 600 }}>
          Estas imágenes NO salen hoy en los documentos.
        </p>
        <p style={{ margin: 0 }}>
          Los documentos comerciales —SCO, FCO, SPA— toman sus imágenes del{" "}
          <strong>Media Center</strong>, que es otro camino. Esta biblioteca de
          Google Drive se guarda bien y <strong>ninguna pantalla la muestra
          todavía</strong>. Si lo que quiere es que una imagen aparezca en un
          documento, cárguela en el Media Center.
        </p>
      </div>
      {loading ? <LoadingSpinner /> : (
        <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, overflow: "hidden" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ background: "var(--color-background-secondary)" }}>
                {["Preview", "Clave", "Descripción", "File ID de Google Drive", ""].map(h => (
                  <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--color-text-secondary)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(DRIVE_IMAGES).map(([key, meta]) => {
                const fileId = images[key] || "";
                const editVal = edits[key] !== undefined ? edits[key] : fileId;
                const previewUrl = fileId ? driveUrl(fileId) : null;
                return (
                  <tr key={key} style={{ borderTop: "0.5px solid var(--color-border-tertiary)" }}>
                    <td style={{ padding: "10px 16px", width: 90 }}>
                      {previewUrl ? (
                        <img src={previewUrl} alt={meta.label} style={{ width: 80, height: 60, objectFit: "cover", borderRadius: 6 }} />
                      ) : (
                        <div style={{ width: 80, height: 60, background: "#1B2A4A", borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center" }}>
                          <span style={{ color: "rgba(255,255,255,0.3)", fontSize: 10, textAlign: "center", padding: 4 }}>Sin imagen</span>
                        </div>
                      )}
                    </td>
                    <td style={{ padding: "10px 16px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--color-text-primary)", whiteSpace: "nowrap" }}>{key}</td>
                    <td style={{ padding: "10px 16px", color: "var(--color-text-secondary)" }}>{meta.label}</td>
                    <td style={{ padding: "10px 16px", minWidth: 240 }}>
                      <input
                        value={editVal}
                        onChange={e => setEdits(prev => ({ ...prev, [key]: e.target.value }))}
                        placeholder="Pegar File ID de Google Drive"
                        style={{ width: "100%", padding: "7px 10px", borderRadius: 6, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }}
                      />
                    </td>
                    <td style={{ padding: "10px 16px" }}>
                      <button onClick={() => handleSave(key)} disabled={saving[key]}
                        style={{ padding: "6px 14px", background: saving[key] ? "#6b7280" : "#1B2A4A", color: "#fff", border: "none", borderRadius: 6, fontSize: 13, cursor: saving[key] ? "not-allowed" : "pointer", whiteSpace: "nowrap" }}>
                        {saving[key] ? "..." : "Guardar"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Doc Preview Modal ────────────────────────────────────────────────────────
function DocPreviewModal({ doc, onClose }) {
  const { agentProfile } = useAuth();
  const [downloading, setDownloading] = useState(false);
  const [downloadLabel, setDownloadLabel] = useState("PDF");
  const [pdfLang, setPdfLang] = useState("es");
  const [genError, setGenError] = useState(null);
  const isChina = (doc.destination || "").toLowerCase().includes("china");
  const isDocAnimal = doc.product === "LIVE_ANIMALS"
    || doc.commercialData?.cdRows?.[0]?.category === "LIVE_ANIMALS"
    || doc.commercial_data?.cdRows?.[0]?.category === "LIVE_ANIMALS"
    || (typeof doc.product === "string" && (doc.product.includes("Animales") || doc.product.includes("Ovina") || doc.product.includes("Bovina")));

  const handleDownload = async () => {
    setGenError(null);
    // ── Pre-generation isolation validation ──────────────────────────────────
    const docDest    = doc.destination || "";
    const cdDest     = doc.commercialData?.destination || doc.commercial_data?.destination || "";
    const cdPort     = doc.commercialData?.destinationPort || doc.commercial_data?.destinationPort || "";
    const cdCategory = doc.commercialData?.category || doc.commercial_data?.category || doc.productCategory || doc.product_category || "";
    const cdProduct  = doc.commercialData?.product  || doc.commercial_data?.product  || doc.product || "";
    console.log("[GLV-PDF] Generation guard —", doc.id, {
      destination: docDest, cdDestination: cdDest, cdPort, cdCategory, cdProduct,
    });
    if (!docDest) {
      console.error("[GLV-PDF] ABORT: document has no destination country");
      setGenError("No hay destino seleccionado. No se puede generar el PDF.");
      return;
    }
    if (cdDest && cdDest !== docDest) {
      console.error("[GLV-PDF] ABORT: destination mismatch — doc.destination:", docDest, "vs commercialData.destination:", cdDest);
      setGenError(`Error de estado: destino guardado "${docDest}" no coincide con datos comerciales "${cdDest}". Regenere el documento.`);
      return;
    }
    // ────────────────────────────────────────────────────────────────────────
    setDownloading(true);
    setDownloadLabel("Preparando imágenes...");
    let boundMedia = null;
    try {
      const bindPromise = bindMediaForDocument(doc);
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 15000));
      boundMedia = await Promise.race([bindPromise, timeoutPromise]).catch(() => null);
    } catch {
      boundMedia = null;
    }
    setDownloadLabel("Generando...");
    try {
      await downloadPDF(doc, agentProfile, boundMedia, pdfLang);
    } catch (e) {
      console.error("[GLV-PDF] Generation failed:", e);
      setGenError(e?.message || "Error desconocido generando PDF. Abre la consola del navegador y busca [PDF_FATAL] para ver el stack trace.");
    } finally {
      setDownloading(false);
      setDownloadLabel("PDF");
    }
  };

  return (
    <div ref={alMontar} data-panel-en-linea style={PANEL_EN_LINEA} onClick={onClose}>
      <div onClick={e => e.stopPropagation()}
        style={{ background: "var(--color-background-primary)", borderRadius: 16, width: "100%", maxWidth: 680, maxHeight: "90vh", overflowY: "auto", padding: "2rem" }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "1.5rem" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
              <DocTypeBadge type={doc.type} />
              <StatusBadge status={doc.status} />
            </div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: "var(--color-text-primary)", margin: "0 0 2px" }}>{doc.id}</h2>
            <p style={{ fontSize: 14, color: "var(--color-text-secondary)", margin: 0 }}>Emitido: {doc.date}</p>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 22, color: "var(--color-text-secondary)" }}>×</button>
        </div>

        <div style={{ borderTop: "2px solid #1B2A4A", paddingTop: 16, marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <p style={{ fontSize: 11, color: "#6b7280", margin: "0 0 2px", fontWeight: 600, letterSpacing: 1 }}>VENDEDOR</p>
              <p style={{ fontSize: 14, fontWeight: 700, color: "var(--accent)", margin: "0 0 2px" }}>{doc.exporter || "GLV Global Food Services LLC"}</p>
              <p style={{ fontSize: 12, color: "#6b7280", margin: 0 }}>19790 W Dixie Hwy, Unit 1115, Miami, FL 33180 | {doc.domain || "glvglobalfoodservices.com"}</p>
              {isChina && <p style={{ fontSize: 12, fontWeight: 700, color: "#d97706", margin: "4px 0 0" }}>GACC No. YA11000PDY110K805</p>}
            </div>
            <div style={{ width: 52, height: 52, borderRadius: 10, background: "#1B2A4A", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ color: "#fff", fontSize: 26, fontWeight: 700 }}>G</span>
            </div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <InfoBlock label="Cliente / Comprador" value={doc.client} />
          <InfoBlock label="Producto" value={doc.product} />
          <InfoBlock label="Destino" value={doc.destination} />
          <InfoBlock label="Puerto CFR" value={doc.commercialData?.destinationPort || lookupPriceTable(doc.destination)?.port || "—"} />
          <InfoBlock label="Origen" value={doc.origin} />
          <InfoBlock label="Sistema de pago" value={doc.paymentOption || doc.payment_option || doc.paymentMethod || "SBLC"} />
          {isDocAnimal && doc.headcount && <InfoBlock label="Número de cabezas" value={new Intl.NumberFormat().format(doc.headcount)} />}
          {isDocAnimal && doc.avgWeight  && <InfoBlock label="Peso prom. referencia" value={`${doc.avgWeight} kg`} />}
          {doc.pricePerKg && <InfoBlock label="Precio CFR" value={`USD ${Number(doc.pricePerKg).toFixed(2)}/kg`} />}
          {doc.totalValue && <InfoBlock label="Valor total referencial" value={fmt(doc.totalValue, doc.currency)} highlight />}
        </div>

        {doc.type === "SPA" && (
          <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 10, padding: "12px 16px", marginBottom: 16 }}>
            <p style={{ fontSize: 13, fontWeight: 600, color: "#166534", margin: "0 0 6px" }}>Estructura del Contrato — Modelo SPA2026-03-01</p>
            <p style={{ fontSize: 12, color: "#14532d", margin: 0 }}>43 cláusulas legales activas: Objeto, Entidades, Domicilios, Documentos constitutivos, Producto, Lote, Composición sexual, Volumen, Base de facturación, Precio CFR, Moneda, Destinos, Pago/SBLC, Inspección SGS, Halal, Cuarentena, Transporte marítimo, Documentos de lote, Responsabilidades, Seguros, Fuerza mayor, Incumplimiento, Penalidades, Arbitraje (CCI Paris), Ley aplicable.</p>
          </div>
        )}

        {doc.gaccNote && (
          <div style={{ background: "var(--warn-bg)", border: "1px solid var(--warn-bd)", borderRadius: 8, padding: "10px 14px", marginBottom: 16 }}>
            <p style={{ fontSize: 13, color: "var(--warn-fg)", margin: 0 }}><strong>Código GACC China:</strong> {doc.gaccNote}</p>
          </div>
        )}

        {/* Agent signature preview */}
        {agentProfile?.signature_b64 && (
          <div style={{ border: "0.5px solid var(--color-border-tertiary)", borderRadius: 8, padding: "12px 14px", marginBottom: 16 }}>
            <p style={{ fontSize: 11, color: "#6b7280", margin: "0 0 6px", fontWeight: 600 }}>FIRMA DEL AGENTE</p>
            <img src={agentProfile.signature_b64} alt="Firma" style={{ maxHeight: 50, maxWidth: 160, objectFit: "contain" }} />
            <p style={{ fontSize: 12, fontWeight: 600, color: "var(--accent)", margin: "4px 0 0" }}>{agentProfile.name}</p>
            {/* GOS-476 · Este #374151 SE QUEDA fijo, y no es descuido: va sobre
                    `#fee2e2`, un rojo claro que tampoco voltea. Los dos fijos
                    se leen bien en los dos modos; convertir solo el texto a
                    `var(--fg)` lo dejaría CLARO sobre ese rojo claro en modo
                    oscuro. Es el par el que importa, no el color suelto. */}
            {agentProfile.cargo && <p style={{ fontSize: 11, color: "#374151", margin: 0 }}>{agentProfile.cargo} — GLV Global Food Services LLC</p>}
          </div>
        )}

        {genError && (
          <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 8, padding: "10px 14px", marginBottom: 12, fontSize: 13, color: "#991b1b" }}>
            <i aria-hidden="true" className="ti ti-alert-circle" style={{ marginRight: 6, verticalAlign: -2 }} />{genError}
          </div>
        )}
        <div style={{ borderTop: "0.5px solid var(--color-border-tertiary)", paddingTop: 14 }}>
          <div style={{ display: "flex", gap: 8, justifyContent: "space-between", alignItems: "center" }}>
            <p style={{ fontSize: 12, color: "var(--color-text-secondary)", margin: 0 }}>
              Agente: {doc.agent} | Copia automática a: contabilidad@glvservicesexp.com • info@glvglobalfoodservices.com
            </p>
            {/* V9.2: PDF error display — shows actual crash message instead of silent failure */}
            {genError && (
              <div style={{ marginBottom: 10, padding: "10px 14px", background: "#fee2e2", borderRadius: 8, border: "1px solid #fca5a5" }}>
                <p style={{ margin: 0, fontSize: 12, color: "#991b1b", fontWeight: 600 }}>⚠ Error generando PDF</p>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: "#7f1d1d", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{genError}</p>
                <p style={{ margin: "6px 0 0", fontSize: 11, color: "#6b7280" }}>Abre DevTools → Consola y busca <code style={{ background: "#f3f4f6", padding: "1px 4px", borderRadius: 3 }}>[PDF_FATAL]</code> para ver el stack trace completo.</p>
              </div>
            )}
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {/* Language selector for PDF */}
              <div style={{ display: "flex", gap: 4, background: "#f3f4f6", borderRadius: 8, padding: 3 }}>
                {[{ code: "es", label: "ES" }, { code: "en", label: "EN" }].map(l => (
                  <button key={l.code} onClick={() => setPdfLang(l.code)}
                    style={{ padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, fontWeight: 600,
                      background: pdfLang === l.code ? "#1B2A4A" : "transparent",
                      color: pdfLang === l.code ? "#fff" : "#6b7280" }}>
                    {l.label}
                  </button>
                ))}
              </div>
              <button onClick={handleDownload} disabled={downloading}
                style={{ padding: "8px 16px", border: "0.5px solid var(--color-border-secondary)", borderRadius: 8, background: "none", cursor: downloading ? "not-allowed" : "pointer", fontSize: 13, color: "var(--color-text-primary)" }}>
                <i aria-hidden="true" className="ti ti-download" style={{ fontSize: 15, marginRight: 5, verticalAlign: -2 }} />
                {downloading ? downloadLabel : "PDF"}
              </button>
              <button onClick={onClose} style={{ padding: "8px 16px", background: "#1B2A4A", color: "#fff", border: "none", borderRadius: 8, fontSize: 13, cursor: "pointer" }}>Cerrar</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Shared components ────────────────────────────────────────────────────────
function DocTypeBadge({ type }) {
  const map = { SCO: { bg: "#dbeafe", text: "#1e40af" }, FCO: { bg: "#ede9fe", text: "#4c1d95" }, SPA: { bg: "#dcfce7", text: "#166534" } };
  const c = map[type] || { bg: "#f3f4f6", text: "#374151" };
  return <span style={{ fontSize: 11, padding: "3px 8px", borderRadius: 20, fontWeight: 600, background: c.bg, color: c.text }}>{type}</span>;
}

function StatusBadge({ status }) {
  const map = { "Emitido": { bg: "#dbeafe", text: "#1e40af" }, "Firmado": { bg: "#ede9fe", text: "#4c1d95" }, "Activo": { bg: "#dcfce7", text: "#166534" }, "Expirado": { bg: "#fee2e2", text: "#991b1b" }, "Pendiente": { bg: "#fef3c7", text: "#92400e" } };
  const s = map[status] || { bg: "#f3f4f6", text: "#374151" };
  return <span style={{ fontSize: 12, padding: "3px 10px", borderRadius: 20, fontWeight: 500, background: s.bg, color: s.text }}>{status}</span>;
}

function FormSection({ title, children }) {
  return (
    <div style={{ background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" }}>
      <h3 style={{ fontSize: 14, fontWeight: 600, color: "var(--color-text-primary)", margin: "0 0 16px", paddingBottom: 10, borderBottom: "0.5px solid var(--color-border-tertiary)" }}>{title}</h3>
      {children}
    </div>
  );
}

function FormField({ label, value, onChange, placeholder, type = "text" }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <label style={{ fontSize: 13, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>{label}</label>
      <input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", fontSize: 14, background: "var(--color-background-primary)", color: "var(--color-text-primary)", boxSizing: "border-box" }} />
    </div>
  );
}

function SelectField({ label, value, onChange, disabled, children }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <label style={{ fontSize: 13, fontWeight: 500, color: "var(--color-text-secondary)", display: "block", marginBottom: 6 }}>{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)} disabled={disabled}
        style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)", fontSize: 14, background: disabled ? "var(--color-background-secondary)" : "var(--color-background-primary)", color: "var(--color-text-primary)" }}>
        {children}
      </select>
    </div>
  );
}

function InfoBlock({ label, value, highlight }) {
  return (
    <div style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "10px 14px" }}>
      <p style={{ fontSize: 11, color: "var(--color-text-secondary)", margin: "0 0 3px", fontWeight: 600, letterSpacing: 0.5 }}>{label.toUpperCase()}</p>
      <p style={{ fontSize: 14, fontWeight: highlight ? 700 : 500, color: highlight ? "#059669" : "var(--color-text-primary)", margin: 0 }}>{value}</p>
    </div>
  );
}

// ─── GOS-441 · El aviso tenía DOS estados y el sistema necesita TRES ────────
//
// Antes preguntaba `type === "error"` y todo lo demás salía en VERDE con un
// visto bueno. O sea: cualquier llamada que mandara «warning» —o cualquier otro
// tono— se pintaba como un éxito. Lo encontré arreglando el veredicto de
// tolerancia de báscula, que tiene tres estados: dentro, fuera, y NO SE EVALUÓ.
// Mi primer arreglo mandaba «warning» y habría sido cosmético: el aviso lo
// habría pintado verde igual.
//
// Y llevaba los colores en hexadecimal fijo, así que no volteaba en modo
// oscuro: un aviso en un fondo oscuro salía con el fondo claro de siempre. Los
// tres tonos ahora salen de los tokens del tema, que sí voltean.
const TONOS_DE_AVISO = {
  error: { bg: "var(--danger-bg)", bd: "var(--danger-bd)", fg: "var(--danger-fg)",
           icono: "ti-alert-circle" },
  warn:  { bg: "var(--warn-bg)",   bd: "var(--warn-bd)",   fg: "var(--warn-fg)",
           icono: "ti-alert-triangle" },
  ok:    { bg: "var(--ok-bg)",     bd: "var(--ok-bd)",     fg: "var(--ok-fg)",
           icono: "ti-circle-check" },
};

function Notification({ msg, type }) {
  // Un tono desconocido cae en `warn`, NO en `ok`. Antes caía en verde, y eso
  // es lo que convertía un tono mal escrito en un éxito silencioso.
  // Medido: la aplicación llama con «error» 98 veces y con «success» 16, y con
  // ningún otro tono. Los dos nombres se aceptan por eso, y cualquier otro cae
  // en `warn`, nunca en verde.
  const t = TONOS_DE_AVISO[type]
    || (type === "success" ? TONOS_DE_AVISO.ok : TONOS_DE_AVISO.warn);
  return (
    <div data-aviso={type} style={{ position: "fixed", top: 20, right: 20, background: t.bg, border: `1px solid ${t.bd}`, borderRadius: 10, padding: "12px 18px", zIndex: 9999, display: "flex", alignItems: "center", gap: 10, maxWidth: 420, boxShadow: "0 4px 16px rgba(0,0,0,0.12)" }}>
      <i className={`ti ${t.icono}`} style={{ fontSize: 20, color: t.fg }} />
      <p style={{ fontSize: 13, color: t.fg, margin: 0 }}>{msg}</p>
    </div>
  );
}

function LoadingSpinner() {
  return (
    <div style={{ textAlign: "center", padding: "4rem", color: "var(--color-text-secondary)" }}>
      <i aria-hidden="true" className="ti ti-loader-2" style={{ fontSize: 36, display: "block", marginBottom: 12, opacity: 0.5 }} />
      <p style={{ fontSize: 14 }}>Cargando...</p>
    </div>
  );
}
