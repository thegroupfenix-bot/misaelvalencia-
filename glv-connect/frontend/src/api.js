const BASE = import.meta.env.VITE_API_URL || "https://misaelvalencia-production.up.railway.app";

function getToken() {
  return localStorage.getItem("glv_token");
}

async function request(method, path, body, signal) {
  const headers = { "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("Error de red");
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || "Error de red");
  }
  return res.json();
}

export const api = {
  // Auth
  login:          (username, password) => request("POST", "/auth/login", { username, password }),
  me:             () => request("GET", "/auth/me"),
  changePassword: (data) => request("POST", "/auth/change-password", data),

  // Documents
  getDocs:      (type) => request("GET", `/documents${type ? `?type=${type}` : ""}`),
  getDoc:       (id)   => request("GET", `/documents/${id}`),
  createDoc:    (data) => request("POST", "/documents", data),
  updateStatus: (id, status) => request("PATCH", `/documents/${id}/status`, { status }),
  deleteDoc:    (id) => request("DELETE", `/documents/${id}`),

  // Audit
  getAudit: (limit = 200) => request("GET", `/audit?limit=${limit}`),

  // Users (legacy list)
  getUsers: () => request("GET", "/users"),

  // Profile
  getProfile:    () => request("GET", "/profile/me"),
  updateProfile: (data) => request("PUT", "/profile/me", data),

  // Images
  getImages:    () => request("GET", "/images"),
  updateImage:  (key, fileId) => request("PUT", `/images/${key}`, { fileId }),

  // Admin — user management (SUPER_ADMIN, CORPORATE_ADMIN)
  adminGetUsers:    ()          => request("GET",   "/admin/users"),
  adminCreateUser:  (data)      => request("POST",  "/admin/users", data),
  adminUpdateUser:  (id, data)  => request("PATCH", `/admin/users/${id}`, data),
  adminResetPwd:    (id, pwd)   => request("POST",  `/admin/users/${id}/reset-password`, { temporary_password: pwd }),
  adminGetRoles:    ()          => request("GET",   "/admin/roles"),
  adminDeleteUser:  (id)        => request("DELETE", `/admin/users/${id}`),

  // Clients
  getClients:   (type)   => request("GET",  `/clients${type ? `?type=${type}` : ""}`),
  getClient:    (id)     => request("GET",  `/clients/${id}`),
  createClient: (data)   => request("POST", "/clients", data),
  updateClient: (id, data) => request("PUT", `/clients/${id}`, data),

  // GOS Leads (KYC pipeline — Sprint 1.5)
  getLeads:            (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/clients/leads${q ? `?${q}` : ""}`); },

  // GOS Quote & Supplier Leads (cotizaciones + proveedores pipeline)
  getQuoteLeads:          (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/cotizacion/leads${q ? `?${q}` : ""}`); },
  updateQuoteLeadEstado:  (id, estado)  => request("PATCH", `/cotizacion/leads/${id}/estado`, { estado }),
  getClientKycData:    (id)          => request("GET",   `/clients/${id}/kyc-data`),
  updateKycStatus:     (id, data)    => request("PATCH", `/clients/${id}/kyc-status`, data),
  archiveClient:       (id)          => request("PATCH", `/clients/${id}/archive`),
  deleteLead:          (id)          => request("DELETE", `/clients/${id}`),
  updateLifecycle:     (id, data)    => request("PATCH", `/clients/${id}/lifecycle`, data),
  getLifecycleHistory: (id)          => request("GET",   `/clients/${id}/lifecycle-history`),

  // Client Documents (GOS-04)
  getClientDocuments:   (id)         => request("GET",    `/clients/${id}/documents`),
  deleteClientDocument: (id, docId)  => request("DELETE", `/clients/${id}/documents/${docId}`),
  getClientDocumentUrl: (id, docId)  => request("GET",    `/clients/${id}/documents/${docId}/url`),
  uploadClientDocument: (id, formData) => {
    const token = localStorage.getItem("glv_token");
    return fetch(`${BASE}/clients/${id}/documents/upload`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    }).then(async r => {
      const json = await r.json();
      if (!r.ok) throw new Error(json.error || r.statusText);
      return json;
    });
  },

  // Operations
  getOperations:   (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/operations${q ? `?${q}` : ""}`);
  },
  getOperation:    (id)         => request("GET",   `/operations/${id}`),
  createOperation: (data)       => request("POST",  "/operations", data),
  updateOpStatus:  (id, status) => request("PATCH", `/operations/${id}/status`, { status }),

  // Finance (Phase 7)
  getFinanceSummary:   () => request("GET", "/finance/summary"),
  getFinanceInvoices:  () => request("GET", "/finance/invoices"),
  getFinanceByCountry: () => request("GET", "/finance/by-country"),

  // Tasks / Quality ISO (Phase 8)
  getTasks:   (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/tasks${q ? `?${q}` : ""}`);
  },
  createTask: (data)     => request("POST",   "/tasks", data),
  updateTask: (id, data) => request("PATCH",  `/tasks/${id}`, data),
  deleteTask: (id)       => request("DELETE", `/tasks/${id}`),

  // Price Center
  getPcCategories:       ()           => request("GET",    "/price-center/categories"),
  getPcProducts:         (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/price-center/products${q ? `?${q}` : ""}`); },
  getPcProduct:          (id)          => request("GET",    `/price-center/products/${id}`),
  getPcBreeds:           (species)     => request("GET",    `/price-center/breeds${species ? `?species=${species}` : ""}`),
  adminCreatePcProduct:    (data)       => request("POST",   "/price-center/products", data),
  adminUpdatePcProduct:    (id, data)   => request("PATCH",  `/price-center/products/${id}`, data),
  adminArchivePcProduct:   (id)         => request("DELETE", `/price-center/products/${id}`),
  adminRestorePcProduct:   (id)         => request("POST",   `/price-center/products/${id}/restore`),
  adminDuplicatePcProduct: (id)         => request("POST",   `/price-center/products/${id}/duplicate`),
  adminBulkPcProducts:     (data)       => request("POST",   "/price-center/products/bulk", data),
  getPcPriceHistory:       (id)         => request("GET",    `/price-center/products/${id}/price-history`),
  adminCreatePcCategory:   (data)       => request("POST",   "/price-center/categories", data),
  adminUpdatePcCategory:   (id, data)   => request("PATCH",  `/price-center/categories/${id}`, data),
  adminCreatePcBreed:      (data)       => request("POST",   "/price-center/breeds", data),

  // ─── Media Center ─────────────────────────────────────────────────────────────
  getMedia:            (params = {}, signal) => {
    const qs = new URLSearchParams(params).toString();
    return request("GET", `/media${qs ? "?" + qs : ""}`, undefined, signal);
  },
  getMediaItem:        (id) => request("GET", `/media/${id}`),
  uploadMedia:         (formData) => {
    const token = localStorage.getItem("glv_token");
    return fetch(`${BASE}/media/upload`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    }).then(r => r.json());
  },
  updateMedia:         (id, data) => request("PATCH",  `/media/${id}`, data),
  deleteMedia:         (id)       => request("DELETE", `/media/${id}`),
  restoreMedia:        (id)       => request("POST",   `/media/${id}/restore`),
  archiveMedia:        (id)       => request("POST",   `/media/${id}/archive`),
  purgeMedia:          (id)       => request("DELETE", `/media/${id}/purge`),
  getMediaMatch:       (category, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request("GET", `/media/match/${category}${qs ? "?" + qs : ""}`);
  },
  getMediaCategories:   () => request("GET",  "/media/categories"),
  getR2Status:          () => request("GET",  "/media/r2-status"),
  pingR2:               () => request("GET",  "/media/r2-ping"),
  reconcileMedia:       () => request("POST", "/media/reconcile"),
  reconcileMediaStatus: () => request("GET",  "/media/reconcile/status"),
  bindMedia:            (params) => request("POST", "/media/bind", params),

  // ─── GOS-06J Catalogs ────────────────────────────────────────────────────────
  getCatalogCountries:       ()           => request("GET",  "/clients/catalog/countries"),
  getCatalogEntityTypes:     ()           => request("GET",  "/clients/catalog/entity-types"),
  getCatalogProducts:        ()           => request("GET",  "/clients/catalog/products"),
  getCatalogDocCategories:   ()           => request("GET",  "/clients/catalog/document-categories"),
  getCatalogDocTypes:        (params={})  => { const q = new URLSearchParams(params).toString(); return request("GET", `/clients/catalog/document-types${q?"?"+q:""}`); },
  createCatalogDocType:      (data)       => request("POST", "/clients/catalog/document-types", data),

  // ─── GOS-06J Country Intelligence ────────────────────────────────────────────
  getClientCountries:    (id)       => request("GET",    `/clients/${id}/countries`),
  addClientCountry:      (id, data) => request("POST",   `/clients/${id}/countries`, data),
  removeClientCountry:   (id, relId)=> request("DELETE", `/clients/${id}/countries/${relId}`),

  // ─── GOS-06J Entity Types ─────────────────────────────────────────────────────
  getClientEntityTypes:  (id)       => request("GET",    `/clients/${id}/entity-types`),
  addClientEntityType:   (id, data) => request("POST",   `/clients/${id}/entity-types`, data),
  removeClientEntityType:(id, relId)=> request("DELETE", `/clients/${id}/entity-types/${relId}`),

  // ─── GOS-06J Product Intelligence ────────────────────────────────────────────
  getClientProducts:     (id)       => request("GET",    `/clients/${id}/products`),
  addClientProduct:      (id, data) => request("POST",   `/clients/${id}/products`, data),
  removeClientProduct:   (id, relId)=> request("DELETE", `/clients/${id}/products/${relId}`),

  // ─── GOS-06J Timeline ────────────────────────────────────────────────────────
  getClientTimeline:     (id, params={}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/clients/${id}/timeline${q?"?"+q:""}`); },
  addClientTimelineEvent:(id, data)      => request("POST", `/clients/${id}/timeline`, data),

  // ─── GOS-06J Relationships ────────────────────────────────────────────────────
  getClientRelationships:   (id)        => request("GET",    `/clients/${id}/relationships`),
  addClientRelationship:    (id, data)  => request("POST",   `/clients/${id}/relationships`, data),
  removeClientRelationship: (id, relId) => request("DELETE", `/clients/${id}/relationships/${relId}`),

  // ─── GOS-06J Notes ───────────────────────────────────────────────────────────
  getClientNotes:    (id)            => request("GET",    `/clients/${id}/notes`),
  addClientNote:     (id, data)      => request("POST",   `/clients/${id}/notes`, data),
  updateClientNote:  (id, nId, data) => request("PATCH",  `/clients/${id}/notes/${nId}`, data),
  deleteClientNote:  (id, nId)       => request("DELETE", `/clients/${id}/notes/${nId}`),
};
