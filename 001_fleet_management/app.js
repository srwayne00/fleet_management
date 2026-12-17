const STORAGE_PREFIX = "frota-em-dia:records:";
const GUEST_KEY = `${STORAGE_PREFIX}guest`;
const ACTIVE_USER_KEY = "frota-em-dia:active-user";
const CONFIG_KEY = "frota-em-dia:supabase";
const TYPES = {
  vehicle: { label: "Veículo", plural: "Veículos", title: "Cadastro do veículo", view: "vehicles" },
  checklist: { label: "Checklist", plural: "Checklists", title: "Novo checklist", view: "checklist" },
  maintenance: { label: "Manutenção", plural: "Manutenções", title: "Nova manutenção", view: "maintenance" },
  fuel: { label: "Abastecimento", plural: "Abastecimentos", title: "Novo abastecimento", view: "fuel" },
  expense: { label: "Despesa", plural: "Despesas", title: "Nova despesa", view: "expenses" },
  document: { label: "Documento", plural: "Documentos", title: "Novo documento", view: "documents" }
};

const main = document.querySelector("#app-main");
const recordDialog = document.querySelector("#record-dialog");
const recordForm = document.querySelector("#record-form");
const cloudDialog = document.querySelector("#cloud-dialog");
const toastElement = document.querySelector("#toast");
const syncIndicator = document.querySelector("#sync-indicator");
const lastSynced = document.querySelector("#last-synced");
let activeUserId = localStorage.getItem(ACTIVE_USER_KEY);
let records = loadRecords(activeUserId ? `${STORAGE_PREFIX}${activeUserId}` : GUEST_KEY);
let currentView = "dashboard";
let editingId = null;
let dialogKind = null;
let pendingVehicleSlot = null;
let selectedVehicleId = null;
let cloudClient = null;
let cloudClientSignature = "";
let currentUser = null;
let cloudChannel = null;
let authMode = "login";
let installPrompt = null;
let toastTimer;
let syncTimer;
let isSyncing = false;
let syncAgain = false;

function defaultVehicles() {
  return Array.from({ length: 7 }, (_, index) => {
    const slot = index + 1;
    return {
      id: `00000000-0000-4000-8000-${String(slot).padStart(12, "0")}`,
      kind: "vehicle",
      slot,
      location: "",
      brand: "",
      model: "",
      year: "",
      plate: "",
      odometer: "",
      status: "Ativo",
      updatedAt: "2000-01-01T00:00:00.000Z",
      isDeleted: false
    };
  });
}

function loadRecords(key) {
  const saved = localStorage.getItem(key);
  if (!saved) return defaultVehicles();
  try {
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) throw new Error("O conteúdo salvo não é uma lista.");
    return normalizeRecords(parsed);
  } catch (error) {
    console.error("Não foi possível ler os dados locais da frota.", error);
    return defaultVehicles();
  }
}

function persistRecords() {
  const key = activeUserId ? `${STORAGE_PREFIX}${activeUserId}` : GUEST_KEY;
  localStorage.setItem(key, JSON.stringify(records));
}

function activeRecords(kind) {
  return records.filter((record) => !record.isDeleted && (!kind || record.kind === kind));
}

function normalizeRecords(items) {
  return items.map((record) => {
    if (record.kind !== "vehicle") return record;
    const location = record.location ?? (
      record.name && record.name !== `Carro ${record.slot}` ? record.name : ""
    );
    const normalized = { ...record, location };
    delete normalized.name;
    return normalized;
  });
}

function localDateString(date = new Date()) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().slice(0, 10);
}

function vehicleName(id) {
  const vehicle = records.find((record) => record.kind === "vehicle" && record.id === id);
  return vehicle ? vehicleTitle(vehicle) : "Veículo não informado";
}

function vehicleTitle(vehicle) {
  return [vehicle.brand, vehicle.model].filter(Boolean).join(" ") || `Carro ${vehicle.slot}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function formatCurrency(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(amount)
    : "—";
}

const MONTH_ABBREVIATIONS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function formatDate(value) {
  if (!value) return "Sem data";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "Sem data";
  const day = String(date.getDate()).padStart(2, "0");
  const month = MONTH_ABBREVIATIONS[date.getMonth()];
  const year = String(date.getFullYear()).slice(-2);
  return `${day}.${month}.${year}`;
}

function parseFormattedDate(value) {
  const match = /^(\d{2})\.([a-z]{3})\.(\d{2})$/i.exec(value.trim());
  if (!match) return null;
  const monthIndex = MONTH_ABBREVIATIONS.findIndex((month) => month.toLowerCase() === match[2].toLowerCase());
  if (monthIndex < 0) return null;
  const day = Number(match[1]);
  const shortYear = Number(match[3]);
  const year = shortYear < 50 ? 2000 + shortYear : 1900 + shortYear;
  const date = new Date(year, monthIndex, day);
  if (date.getFullYear() !== year || date.getMonth() !== monthIndex || date.getDate() !== day) return null;
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function syncDateField(displayInput) {
  const picker = displayInput.closest(".date-control").querySelector("[data-date-native]");
  const inputValue = displayInput.value.trim();
  if (!inputValue) {
    picker.value = "";
    displayInput.setCustomValidity("");
    displayInput.removeAttribute("aria-invalid");
    return true;
  }
  const isoDate = parseFormattedDate(inputValue);
  if (!isoDate) {
    picker.value = "";
    displayInput.setCustomValidity("Use o formato dd.Mmm.yy, por exemplo 16.Dez.26.");
    displayInput.setAttribute("aria-invalid", "true");
    return false;
  }
  picker.value = isoDate;
  displayInput.setCustomValidity("");
  displayInput.removeAttribute("aria-invalid");
  return true;
}

function formatTimeInput(input) {
  const caret = input.selectionStart ?? input.value.length;
  const digitsBeforeCaret = input.value.slice(0, caret).replace(/\D/g, "").length;
  const digits = input.value.replace(/\D/g, "").slice(0, 6);
  let formatted = digits;
  if (digits.length > 4) formatted = `${digits.slice(0, 2)}:${digits.slice(2, 4)}:${digits.slice(4)}`;
  else if (digits.length > 2) formatted = `${digits.slice(0, 2)}:${digits.slice(2)}`;
  const colonCount = digitsBeforeCaret > 4 ? 2 : digitsBeforeCaret > 2 ? 1 : 0;
  const nextCaret = Math.min(digitsBeforeCaret + colonCount, formatted.length);
  input.value = formatted;
  input.setSelectionRange(nextCaret, nextCaret);
}

function formatCnpjValue(value) {
  const digits = String(value ?? "").replace(/\D/g, "").slice(0, 14);
  let formatted = digits.slice(0, 2);
  if (digits.length > 2) formatted += `.${digits.slice(2, 5)}`;
  if (digits.length > 5) formatted += `.${digits.slice(5, 8)}`;
  if (digits.length > 8) formatted += `/${digits.slice(8, 12)}`;
  if (digits.length > 12) formatted += `-${digits.slice(12, 14)}`;
  return formatted;
}

function formatCnpjInput(input) {
  const caret = input.selectionStart ?? input.value.length;
  const digitsBeforeCaret = input.value.slice(0, caret).replace(/\D/g, "").length;
  const formatted = formatCnpjValue(input.value);
  const separatorsBeforeCaret = [2, 5, 8, 12].filter((position) => digitsBeforeCaret > position).length;
  const nextCaret = Math.min(digitsBeforeCaret + separatorsBeforeCaret, formatted.length);
  input.value = formatted;
  input.setSelectionRange(nextCaret, nextCaret);
}

function dateDistance(value) {
  if (!value) return null;
  const target = new Date(`${value}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function showToast(message, isError = false) {
  toastElement.textContent = message;
  toastElement.classList.toggle("error", isError);
  toastElement.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastElement.classList.remove("show"), 3200);
}

function setSyncState(state, label) {
  syncIndicator.className = `sync-indicator ${state}`;
  syncIndicator.querySelector("span").textContent = label;
}

function updateLastSynced() {
  if (!currentUser) {
    lastSynced.textContent = "";
    return;
  }
  const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(new Date());
  lastSynced.textContent = `Última sincronização: ${time}`;
}

function render() {
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === currentView);
  });
  if (currentView === "dashboard") renderDashboard();
  else renderCollection(currentView);
}

function renderDashboard() {
  const vehicles = activeRecords("vehicle");
  const maintenance = activeRecords("maintenance");
  const documents = activeRecords("document");
  const upcoming = [];

  maintenance.forEach((item) => {
    const days = dateDistance(item.nextDate);
    if (days !== null && days <= 30) upcoming.push({ item, date: item.nextDate, days, type: "Manutenção" });
  });
  documents.forEach((item) => {
    const days = dateDistance(item.expiryDate);
    if (days !== null && days <= 30) upcoming.push({ item, date: item.expiryDate, days, type: "Documento" });
  });
  upcoming.sort((a, b) => a.days - b.days);

  const monthKey = localDateString().slice(0, 7);
  const monthlySpend = activeRecords().filter((item) =>
    ["fuel", "expense", "maintenance"].includes(item.kind) && item.date?.startsWith(monthKey)
  ).reduce((sum, item) => sum + Number(item.total || item.cost || item.amount || 0), 0);
  const overdueCount = upcoming.filter((item) => item.days < 0).length;
  const activeCount = vehicles.filter((item) => item.status !== "Inativo").length;

  main.innerHTML = `
    <div class="page-heading">
      <div><p class="eyebrow">PAINEL DA OPERAÇÃO</p><h1>Visão geral</h1><p class="page-subtitle">Acompanhe os veículos e os destinos de hoje!</p></div>
    </div>
    <div class="dashboard-grid">
      <section class="panel dashboard-vehicles">
        <div class="panel-header"><h2>Seus veículos</h2><button class="text-link" type="button" data-go="vehicles">Ver todos <span aria-hidden="true">→</span></button></div>
        ${vehicles.length ? vehicles.map(vehicleRow).join("") : emptyState("Nenhum veículo cadastrado", "Cadastre os dados dos sete veículos da frota.")}
      </section>
      <aside class="dashboard-sidebar" aria-label="Resumo e próximos vencimentos">
        <section class="stats-grid" aria-label="Resumo da frota">
          ${statCard("Veículos", String(vehicles.length), `${activeCount} ativos na frota`, "▣")}
          ${statCard("Manutenções", String(maintenance.length), overdueCount ? `${overdueCount} vencida(s) ou próxima(s)` : "Registros cadastrados", "⚙", overdueCount ? "warn" : "")}
          ${statCard("Gastos do mês", formatCurrency(monthlySpend), "Combustível, despesas e manutenção", "↗")}
          ${statCard("Atenções", String(upcoming.length), "Documentos e manutenções em 30 dias", "◷", upcoming.some((item) => item.days < 0) ? "warn" : "")}
        </section>
        <section class="panel">
          <div class="panel-header"><h2>Próximos vencimentos</h2><span class="badge ${overdueCount ? "danger" : ""}">${upcoming.length} itens</span></div>
          ${upcoming.length ? `<div class="agenda-list">${upcoming.slice(0, 5).map(agendaItem).join("")}</div>` : emptyState("Tudo em dia", "Vencimentos de documentos e manutenções aparecerão aqui.")}
        </section>
      </aside>
    </div>`;
}

function statCard(label, value, note, icon, variant = "") {
  return `<article class="stat-card"><div class="stat-top"><span>${escapeHtml(label)}</span><span class="stat-icon">${icon}</span></div><div class="stat-value ${variant}">${value}</div><div class="stat-note">${escapeHtml(note)}</div></article>`;
}

function emptyState(title, message) {
  return `<div class="empty-state"><strong>${escapeHtml(title)}</strong><p>${escapeHtml(message)}</p></div>`;
}

function vehicleRow(vehicle) {
  const details = [vehicle.year, vehicle.plate].filter(Boolean).join(" · ") || "Complete os dados do veículo";
  return `<div class="vehicle-row">
    <div class="vehicle-primary"><span class="vehicle-glyph" aria-hidden="true">▰</span><div><div class="vehicle-title">${escapeHtml(vehicleTitle(vehicle))}</div><div class="vehicle-subtitle">${escapeHtml(details)}</div></div></div>
    <span class="badge vehicle-location ${vehicle.location ? "" : "warn"}">${escapeHtml(vehicle.location ? `Local: ${vehicle.location}` : "Local não informado")}</span>
    <div class="vehicle-meta">${vehicle.odometer ? `${escapeHtml(vehicle.odometer)} km` : escapeHtml(details)}</div>
  </div>`;
}

function agendaItem(entry) {
  const urgency = entry.days < 0 ? "danger" : entry.days <= 7 ? "warn" : "";
  const timing = entry.days < 0 ? `Vencido há ${Math.abs(entry.days)} dia(s)` : entry.days === 0 ? "Vence hoje" : `Em ${entry.days} dia(s)`;
  const title = entry.item.title || entry.item.name || entry.type;
  return `<div class="agenda-item"><div class="agenda-date"><strong>${escapeHtml(formatDate(entry.date))}</strong></div><div class="agenda-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(vehicleName(entry.item.vehicleId))} · <span class="badge ${urgency}">${timing}</span></span></div></div>`;
}

function renderCollection(view) {
  const map = {
    vehicles: { kind: "vehicle", title: "Veículos", subtitle: "Ficha e situação dos veículos cadastrados na frota.", eyebrow: "CADASTRO DA FROTA" },
    checklist: { kind: "checklist", title: "Checklist", subtitle: "Checklist de itens básicos, obrigatórios diariamente.", eyebrow: "INSPEÇÃO DE VEÍCULOS" },
    maintenance: { kind: "maintenance", title: "Manutenção", subtitle: "Serviços realizados e próximos cuidados.", eyebrow: "CUIDADOS COM A FROTA" },
    fuel: { kind: "fuel", title: "Abastecimentos", subtitle: "Histórico de abastecimento e consumo por veículo.", eyebrow: "COMBUSTÍVEL" },
    expenses: { kind: "expense", title: "Despesas", subtitle: "Acompanhe os custos da operação.", eyebrow: "CONTROLE DE CUSTOS" },
    documents: { kind: "document", title: "Documentos", subtitle: "Registre documentos e acompanhe os vencimentos.", eyebrow: "DOCUMENTAÇÃO" }
  };
  if (view === "vehicles" && selectedVehicleId) {
    const selectedVehicle = activeRecords("vehicle").find((vehicle) => vehicle.id === selectedVehicleId);
    if (selectedVehicle) {
      renderVehicleDetail(selectedVehicle);
      return;
    }
    selectedVehicleId = null;
  }
  const page = map[view];
  const items = activeRecords(page.kind).sort((a, b) =>
    String(b.date || b.identifiedDate || b.expiryDate || "").localeCompare(String(a.date || a.identifiedDate || a.expiryDate || ""))
  );
  const addLabel = page.kind === "vehicle" ? "Adicionar veículo" : page.kind === "checklist" ? "Novo checklist" : "Adicionar";
  const iconAddLabel = {
    vehicle: "Adicionar veículo",
    maintenance: "Adicionar manutenção",
    fuel: "Adicionar abastecimento",
    expense: "Adicionar despesa"
  }[page.kind];
  const addButton = page.kind === "checklist"
    ? `<div class="page-heading-actions">
        <button class="icon-action icon-action-primary" type="button" data-add="checklist" aria-label="Novo checklist" title="Novo checklist" data-tooltip="Novo checklist">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4h8l2 2h2v14H4V6h2l2-2Z"/><path d="M9 10h6M9 14h2m4 0v4m-2-2h4"/></svg>
        </button>
        <button class="icon-action" type="button" data-action="toggle-checklist-export" aria-label="Exportar por período" title="Exportar por período" data-tooltip="Exportar por período" aria-expanded="false" aria-controls="checklist-export-period">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v3h14v-3"/></svg>
        </button>
      </div>`
    : iconAddLabel
      ? `<button class="icon-action icon-action-primary" type="button" data-add="${page.kind}" aria-label="${iconAddLabel}" title="${iconAddLabel}" data-tooltip="${iconAddLabel}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
        </button>`
      : `<button class="button button-primary" type="button" data-add="${page.kind}"><span class="plus">+</span> ${addLabel}</button>`;
  const content = page.kind === "checklist"
    ? checklistList(items)
    : items.length
      ? `<div class="record-grid">${items.map((item) => recordCard(item)).join("")}</div>`
      : `<div class="empty-page"><span class="empty-symbol">＋</span><h2>Nenhum registro por aqui</h2><p>Adicione o primeiro registro para acompanhar ${escapeHtml(page.title.toLowerCase())}.</p></div>`;
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">${page.eyebrow}</p><h1>${page.title}</h1><p class="page-subtitle">${page.subtitle}</p></div>${addButton}</div>${content}`;
}

function checklistList(items) {
  const monthStart = `${localDateString().slice(0, 7)}-01`;
  const monthEnd = localDateString();
  const vehicleFor = (item) => records.find((record) => record.kind === "vehicle" && record.id === item.vehicleId);
  const checkCell = (item, key) => {
    const status = item[key];
    if (status === "attention") {
      return `<td class="checklist-check checklist-check-attention" title="Precisa verificar"><span aria-label="Precisa verificar">□</span></td>`;
    }
    if (status === "ok") {
      return `<td class="checklist-check" title="Em ordem"><span aria-label="Em ordem">☑</span></td>`;
    }
    return `<td class="checklist-check"><span aria-label="Não preenchido">□</span></td>`;
  };
  const rows = items.map((item) => {
    const vehicle = vehicleFor(item);
    const hasAttention = ["oilLevel", "coolant", "washerFluid", "tires", "spareTire", "spareKit", "windows"]
      .some((key) => item[key] === "attention");
    return `<tr data-checklist-id="${escapeHtml(item.id)}">
      <td class="checklist-date">${escapeHtml(formatDate(item.date))}</td>
      <td class="checklist-plate">
        <strong>${escapeHtml(vehicle?.plate || "—")}</strong>
        <small>${escapeHtml(vehicleName(item.vehicleId))}</small>
      </td>
      <td>${escapeHtml(item.driver || "—")}</td>
      <td class="checklist-number">${item.odometer ? escapeHtml(item.odometer) : "—"}</td>
      ${checkCell(item, "oilLevel")}
      ${checkCell(item, "coolant")}
      ${checkCell(item, "washerFluid")}
      ${checkCell(item, "tires")}
      ${checkCell(item, "spareTire")}
      ${checkCell(item, "spareKit")}
      ${checkCell(item, "windows")}
      <td class="checklist-observation ${hasAttention ? "has-attention" : ""}">
        <span>${escapeHtml(item.notes || "")}</span>
      </td>
      <td class="checklist-actions">
        <button type="button" data-action="print-checklist" data-id="${escapeHtml(item.id)}" title="Exportar ficha individual" aria-label="Exportar ficha individual">PDF</button>
        <button type="button" data-action="edit" data-id="${escapeHtml(item.id)}" title="Editar">Editar</button>
        <button type="button" data-action="delete" data-id="${escapeHtml(item.id)}" title="Excluir">Excluir</button>
      </td>
    </tr>`;
  }).join("");
  return `<div class="checklist-export-period" id="checklist-export-period" hidden>
      <div class="checklist-period">
        <label>De <input type="date" id="checklist-period-start" value="${monthStart}"></label>
        <label>Até <input type="date" id="checklist-period-end" value="${monthEnd}"></label>
      </div>
      <button class="button button-quiet button-small" type="button" data-action="export-checklists" aria-label="Baixar checklists em Excel (.xlsx)">Baixar Excel (.xlsx)</button>
    </div>
  <div class="panel checklist-table-wrap">
    <table class="checklist-table">
      <thead><tr>
        <th>Data</th><th>Placa</th><th>Motorista</th><th>KM Atual</th>
        <th>Nível Óleo</th><th>Arrefec.</th><th>Agua PB</th><th>Pneus</th>
        <th>Estepe</th><th>Kit Estepe</th><th>Vidros</th><th>Obs</th><th></th>
      </tr></thead>
      <tbody>${rows || `<tr><td class="checklist-empty" colspan="13">Nenhum checklist cadastrado. Use “Novo checklist” para adicionar uma inspeção.</td></tr>`}</tbody>
    </table>
  </div>`;
}

function recordCard(item) {
  const fields = {
    vehicle: vehicleCardContent(item),
    checklist: checklistCardContent(item),
    maintenance: maintenanceCardContent(item),
    fuel: fuelCardContent(item),
    expense: expenseCardContent(item),
    document: documentCardContent(item)
  };
  const title = fields[item.kind].title;
  const subtitle = fields[item.kind].subtitle;
  const amount = fields[item.kind].amount;
  const details = fields[item.kind].details;
  const editLabel = item.kind === "vehicle" ? "Editar ficha" : "Editar";
  const deleteAction = item.kind === "vehicle" ? "" : `<button type="button" data-action="delete" data-id="${escapeHtml(item.id)}">Excluir</button>`;
  const openAction = item.kind === "vehicle" ? `<button type="button" data-open-vehicle="${escapeHtml(item.id)}">Abrir ficha</button>` : "";
  const completeAction = item.kind === "maintenance" && item.status === "identified"
    ? `<button type="button" data-action="complete" data-id="${escapeHtml(item.id)}">Mover para realizadas</button>`
    : "";
  return `<article class="record-card">
    <div class="record-card-top"><div><h3>${escapeHtml(title)}</h3><p class="record-subtitle">${escapeHtml(subtitle)}</p></div>${item.kind === "vehicle" ? `<span class="badge ${item.status === "Inativo" ? "warn" : ""}">${escapeHtml(item.status || "Ativo")}</span>` : ""}</div>
    ${amount ? `<div class="record-amount">${escapeHtml(amount)}</div>` : ""}
    <div class="record-details">${details.map((detail) => `<span>${escapeHtml(detail)}</span>`).join("")}</div>
    <div class="record-actions">${openAction}${completeAction}<button type="button" data-action="edit" data-id="${escapeHtml(item.id)}">${editLabel}</button>${deleteAction}</div>
  </article>`;
}

function renderVehicleDetail(vehicle) {
  const history = activeRecords("maintenance")
    .filter((item) => item.vehicleId === vehicle.id && item.status !== "identified")
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const identified = activeRecords("maintenance")
    .filter((item) => item.vehicleId === vehicle.id && item.status === "identified")
    .sort((a, b) => String(b.identifiedDate || "").localeCompare(String(a.identifiedDate || "")));
  const specifications = [
    { title: "Pneus", items: [["Medida", vehicle.tireSize]] },
    { title: "Óleos e fluidos", items: [["Óleo do motor", vehicle.engineOil], ["Óleo do câmbio", vehicle.transmissionOil], ["Fluido de freio", vehicle.brakeFluid]] },
    { title: "Filtros", items: [["Óleo", vehicle.oilFilter], ["Ar do motor", vehicle.airFilter], ["Combustível", vehicle.fuelFilter], ["Ar-condicionado", vehicle.cabinFilter]] },
    { title: "Ignição e freios", items: [["Cabos e Velas", vehicle.ignitionCable], ["Pastilhas de Freio", vehicle.sparkPlug]] }
  ];
  const specCards = specifications.map((group) => `
    <section class="spec-card">
      <h3>${group.title}</h3>
      <dl>${group.items.map(([label, value]) => `<div><dt>${label}</dt><dd>${value ? escapeHtml(value) : "Não informado"}</dd></div>`).join("")}</dl>
    </section>`).join("");
  const pendingContent = identified.length
    ? `<div class="maintenance-list">${identified.map((item) => maintenanceEntry(item, true)).join("")}</div>`
    : `<div class="empty-state"><strong>Nenhuma manutenção identificada</strong><p>Registre aqui os serviços que precisam de atenção.</p></div>`;
  const historyContent = history.length
    ? `<div class="maintenance-list">${history.map((item) => maintenanceEntry(item, false)).join("")}</div>`
    : `<div class="empty-state"><strong>Histórico vazio</strong><p>As manutenções realizadas neste veículo aparecerão aqui.</p></div>`;

  main.innerHTML = `
    <div class="page-heading">
      <div>
        <button class="text-link back-link" type="button" data-go="vehicles">← Voltar aos veículos</button>
        <p class="eyebrow">FICHA DO VEÍCULO</p>
        <h1>${escapeHtml(vehicleTitle(vehicle))}</h1>
        <p class="page-subtitle">${escapeHtml([vehicle.year, vehicle.plate, vehicle.location ? `Local: ${vehicle.location}` : ""].filter(Boolean).join(" · ") || "Complete os dados e especificações do veículo.")}</p>
      </div>
      <div class="vehicle-detail-actions">
        <button class="icon-action" type="button" data-action="print-vehicle" data-id="${escapeHtml(vehicle.id)}" aria-label="Exportar ficha do veículo em PDF" title="Exportar ficha do veículo em PDF" data-tooltip="Exportar PDF">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v3h14v-3"/></svg>
        </button>
        <button class="icon-action" type="button" data-action="edit" data-id="${escapeHtml(vehicle.id)}" aria-label="Editar ficha do veículo" title="Editar ficha do veículo" data-tooltip="Editar ficha">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5 5 5M4 20l4.2-.9L19 8.3 15.7 5 4.9 15.8 4 20Z"/></svg>
        </button>
      </div>
    </div>
    <section class="spec-grid" aria-label="Especificações do veículo">${specCards}</section>
    <section class="panel detail-section">
      <div class="panel-header">
        <div><h2>Manutenções identificadas</h2><p class="section-caption">Pendências registradas com a data em que foram identificadas.</p></div>
        <button class="button button-quiet button-small" type="button" data-add="maintenance" data-status="identified" data-vehicle-id="${escapeHtml(vehicle.id)}"><span class="plus">+</span> Identificar manutenção</button>
      </div>
      ${pendingContent}
    </section>
    <section class="panel detail-section">
      <div class="panel-header">
        <div><h2>Histórico de manutenções</h2><p class="section-caption">Serviços realizados e valores por data.</p></div>
        <button class="button button-primary button-small" type="button" data-add="maintenance" data-status="completed" data-vehicle-id="${escapeHtml(vehicle.id)}"><span class="plus">+</span> Registrar serviço</button>
      </div>
      ${historyContent}
    </section>`;
  main.insertAdjacentHTML("beforeend", `
    <div class="vehicle-danger-zone">
      <button class="button button-danger" type="button" data-action="delete" data-id="${escapeHtml(vehicle.id)}">Excluir veículo</button>
    </div>`);
}

function maintenanceEntry(item, isIdentified) {
  const dateLabel = isIdentified ? "Identificada em" : "Realizada em";
  const date = isIdentified ? (item.identifiedDate || item.date) : item.date;
  const partsCost = Number(item.partsCost || 0);
  const laborCost = Number(item.laborCost || 0);
  const total = item.cost !== undefined && item.cost !== "" ? Number(item.cost) : partsCost + laborCost;
  const costs = [];
  if (item.partsCost !== undefined && item.partsCost !== "") costs.push(`Peças: ${formatCurrency(partsCost)}`);
  if (item.laborCost !== undefined && item.laborCost !== "") costs.push(`Mão de obra: ${formatCurrency(laborCost)}`);
  return `<article class="maintenance-entry">
    <div class="maintenance-entry-date"><span>${dateLabel}</span><strong>${escapeHtml(formatDate(date))}</strong>${item.odometer ? `<small>${escapeHtml(item.odometer)} km</small>` : ""}</div>
    <div class="maintenance-entry-copy"><h3>${escapeHtml(item.title || "Manutenção")}</h3>${item.notes ? `<p>${escapeHtml(item.notes)}</p>` : ""}${costs.length ? `<div class="record-details">${costs.map((cost) => `<span>${escapeHtml(cost)}</span>`).join("")}</div>` : ""}</div>
    ${!isIdentified || total ? `<div class="maintenance-entry-total"><span>${isIdentified ? "Estimativa" : "Total"}</span><strong>${total ? escapeHtml(formatCurrency(total)) : "—"}</strong></div>` : ""}
    <div class="maintenance-entry-actions">${isIdentified ? `<button type="button" data-action="complete" data-id="${escapeHtml(item.id)}">Mover para realizadas</button>` : ""}<button type="button" data-action="edit" data-id="${escapeHtml(item.id)}">Editar</button></div>
  </article>`;
}

function vehicleCardContent(item) {
  return {
    title: vehicleTitle(item),
    subtitle: item.location ? `Local: ${item.location}` : "Local não informado",
    amount: "",
    details: [
      item.plate ? `Placa: ${item.plate}` : "Placa não informada",
      item.year ? `Ano: ${item.year}` : "Ano não informado",
      item.odometer ? `${item.odometer} km` : "Quilometragem não informada"
    ]
  };
}

function checklistCardContent(item) {
  const vehicle = records.find((record) => record.kind === "vehicle" && record.id === item.vehicleId);
  const checks = [
    ["oilLevel", "Nível do óleo"],
    ["coolant", "Arrefecimento"],
    ["washerFluid", "Água do para-brisa"],
    ["tires", "Pneus"],
    ["spareTire", "Estepe"],
    ["spareKit", "Kit estepe"],
    ["windows", "Vidros"]
  ];
  return {
    title: `Checklist · ${vehicleName(item.vehicleId)}`,
    subtitle: item.driver || "Motorista não informado",
    amount: "",
    details: [
      `Data: ${formatDate(item.date)}`,
      `Placa: ${vehicle?.plate || "Não informada"}`,
      item.odometer ? `${item.odometer} km` : "Quilometragem não informada",
      item.estimatedLocation ? `Local estimado: ${item.estimatedLocation}` : "",
      ...checks.map(([key, label]) => {
        const status = item[key] === "ok" ? "Em ordem" : item[key] === "attention" ? "Precisa verificar" : "Não preenchido";
        return `${label}: ${status}`;
      }),
      item.notes || ""
    ].filter(Boolean)
  };
}

function maintenanceCardContent(item) {
  const isIdentified = item.status === "identified";
  return {
    title: item.title || "Manutenção",
    subtitle: vehicleName(item.vehicleId),
    amount: item.cost ? formatCurrency(item.cost) : "",
    details: [
      `${isIdentified ? "Identificada" : "Realizada"}: ${formatDate(isIdentified ? (item.identifiedDate || item.date) : item.date)}`,
      isIdentified ? "Pendente" : "",
      item.odometer ? `${item.odometer} km` : "",
      item.nextDate ? `Próxima: ${formatDate(item.nextDate)}` : "",
      item.notes || ""
    ].filter(Boolean)
  };
}

function fuelCardContent(item) {
  const total = item.total || (Number(item.liters) * Number(item.pricePerLiter));
  return {
    title: `Abastecimento · ${vehicleName(item.vehicleId)}`,
    subtitle: item.station || "Posto não informado",
    amount: formatCurrency(total),
    details: [
      `Data: ${formatDate(item.date)}`,
      item.liters ? `${item.liters} L` : "",
      item.pricePerLiter ? `${formatCurrency(item.pricePerLiter)}/L` : "",
      item.odometer ? `${item.odometer} km` : ""
    ].filter(Boolean)
  };
}

function expenseCardContent(item) {
  return {
    title: item.description || item.category || "Despesa",
    subtitle: `${item.category || "Outros"} · ${vehicleName(item.vehicleId)}`,
    amount: formatCurrency(item.amount),
    details: [`Data: ${formatDate(item.date)}`, item.notes || ""].filter(Boolean)
  };
}

function documentCardContent(item) {
  const days = dateDistance(item.expiryDate);
  const status = days === null ? "Sem vencimento" : days < 0 ? `Vencido há ${Math.abs(days)} dia(s)` : days === 0 ? "Vence hoje" : `Vence em ${days} dia(s)`;
  return {
    title: item.title || "Documento",
    subtitle: vehicleName(item.vehicleId),
    amount: "",
    details: [`Vencimento: ${formatDate(item.expiryDate)}`, status, item.notes || ""].filter(Boolean)
  };
}

function checklistStatusLabel(value) {
  return value === "ok" ? "Em ordem" : value === "attention" ? "Precisa verificar" : "Não preenchido";
}

async function exportChecklistsXlsx(items) {
  if (!items.length) {
    showToast("Não há checklists no período selecionado.", true);
    return;
  }
  try {
    const XLSX = await import("https://esm.sh/xlsx@0.18.5");
    const headers = ["Data", "Placa", "Veículo", "Motorista", "KM atual", "Local estimado", "Nível do óleo", "Arrefecimento", "Água do para-brisa", "Pneus", "Estepe", "Kit estepe", "Vidros", "Observações"];
    const rows = items.map((item) => {
      const vehicle = records.find((record) => record.kind === "vehicle" && record.id === item.vehicleId);
      return [
        formatDate(item.date), vehicle?.plate || "", vehicleName(item.vehicleId), item.driver || "", item.odometer || "",
        item.estimatedLocation || "", checklistStatusLabel(item.oilLevel), checklistStatusLabel(item.coolant),
        checklistStatusLabel(item.washerFluid), checklistStatusLabel(item.tires), checklistStatusLabel(item.spareTire),
        checklistStatusLabel(item.spareKit), checklistStatusLabel(item.windows), item.notes || ""
      ];
    });
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    worksheet["!cols"] = headers.map((header, index) => ({
      wch: Math.max(header.length, ...rows.map((row) => String(row[index] || "").length)) + 2
    }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Checklists");
    const start = document.querySelector("#checklist-period-start")?.value || "inicio";
    const end = document.querySelector("#checklist-period-end")?.value || "fim";
    XLSX.writeFile(workbook, `checklists-${start}-${end}.xlsx`, { compression: true });
    showToast("Excel dos checklists exportado.");
  } catch (error) {
    console.error("Falha ao gerar Excel dos checklists.", error);
    showToast("Não foi possível gerar o arquivo Excel.", true);
  }
}

function openChecklistPrint(item) {
  const vehicle = records.find((record) => record.kind === "vehicle" && record.id === item.vehicleId);
  const checkItems = [
    ["Nível do óleo", item.oilLevel],
    ["Arrefecimento", item.coolant],
    ["Água do para-brisa", item.washerFluid],
    ["Pneus", item.tires],
    ["Estepe", item.spareTire],
    ["Kit estepe", item.spareKit],
    ["Vidros", item.windows]
  ];
  printDocument(`Ficha individual - ${vehicleName(item.vehicleId)}`, `
    <section class="print-info">
      <div><small>Data</small><strong>${escapeHtml(formatDate(item.date))}</strong></div>
      <div><small>Veículo</small><strong>${escapeHtml(vehicleName(item.vehicleId))}</strong></div>
      <div><small>Placa</small><strong>${escapeHtml(vehicle?.plate || "Não informada")}</strong></div>
      <div><small>Motorista</small><strong>${escapeHtml(item.driver || "Não informado")}</strong></div>
      <div><small>KM atual</small><strong>${escapeHtml(item.odometer || "Não informado")}</strong></div>
      <div><small>Local estimado</small><strong>${escapeHtml(item.estimatedLocation || "Não informado")}</strong></div>
    </section>
    <table class="print-table"><thead><tr><th>Item analisado</th><th>Situação</th></tr></thead>
      <tbody>${checkItems.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td class="${value === "attention" ? "print-attention" : ""}">${escapeHtml(checklistStatusLabel(value))}</td></tr>`).join("")}</tbody>
    </table>
    ${item.notes ? `<section class="print-notes"><h3>Observações</h3><p>${escapeHtml(item.notes)}</p></section>` : ""}`);
}

async function openVehiclePdf(vehicle) {
  try {
    const { jsPDF } = await import("https://esm.sh/jspdf@2.5.2");
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    let y = 18;
    const writeLine = (text, size = 10, bold = false) => {
      doc.setFont("helvetica", bold ? "bold" : "normal");
      doc.setFontSize(size);
      const lines = doc.splitTextToSize(String(text || ""), 178);
      if (y + lines.length * (size * 0.35) > 280) {
        doc.addPage();
        y = 18;
      }
      doc.text(lines, 16, y);
      y += lines.length * (size * 0.35) + 3;
    };
    const checklistItems = activeRecords("checklist")
      .filter((item) => item.vehicleId === vehicle.id)
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const maintenanceItems = activeRecords("maintenance")
      .filter((item) => item.vehicleId === vehicle.id)
      .sort((a, b) => String(b.date || b.identifiedDate || "").localeCompare(String(a.date || a.identifiedDate || "")));

    writeLine(`Ficha do veículo - ${vehicleTitle(vehicle)}`, 18, true);
    writeLine(`Placa: ${vehicle.plate || "Não informada"}  |  Ano: ${vehicle.year || "Não informado"}`);
    writeLine(`Quilometragem: ${vehicle.odometer || "Não informada"}  |  Local: ${vehicle.location || "Não informado"}`);
    writeLine(`Situação: ${vehicle.status || "Ativo"}`);
    writeLine("Especificações", 13, true);
    [
      ["Medida do pneu", vehicle.tireSize],
      ["Óleo do motor", vehicle.engineOil],
      ["Óleo do câmbio", vehicle.transmissionOil],
      ["Fluido de freio", vehicle.brakeFluid],
      ["Filtro de óleo", vehicle.oilFilter],
      ["Filtro de ar", vehicle.airFilter],
      ["Filtro de combustível", vehicle.fuelFilter],
      ["Filtro do ar-condicionado", vehicle.cabinFilter],
      ["Cabos e velas", vehicle.ignitionCable],
      ["Pastilhas de freio", vehicle.sparkPlug]
    ].forEach(([label, value]) => writeLine(`${label}: ${value || "Não informado"}`));
    writeLine("Últimos checklists", 13, true);
    if (checklistItems.length) {
      checklistItems.slice(0, 10).forEach((item) =>
        writeLine(`${formatDate(item.date)} | Motorista: ${item.driver || "—"} | KM: ${item.odometer || "—"} | ${item.notes || "Sem observações"}`)
      );
    } else {
      writeLine("Nenhum checklist registrado.");
    }
    writeLine("Manutenções", 13, true);
    if (maintenanceItems.length) {
      maintenanceItems.slice(0, 10).forEach((item) =>
        writeLine(`${formatDate(item.date || item.identifiedDate)} | ${item.title || "Manutenção"} | ${item.notes || "Sem observações"}`)
      );
    } else {
      writeLine("Nenhuma manutenção registrada.");
    }
    const filename = `ficha-${vehicleTitle(vehicle).toLowerCase().replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "veiculo"}.pdf`;
    doc.save(filename);
    showToast("Ficha do veículo exportada em PDF.");
  } catch (error) {
    console.error("Falha ao gerar PDF da ficha.", error);
    openVehiclePrint(vehicle);
  }
}

function openVehiclePrint(vehicle) {
  const checklistItems = activeRecords("checklist").filter((item) => item.vehicleId === vehicle.id)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const maintenanceItems = activeRecords("maintenance").filter((item) => item.vehicleId === vehicle.id)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const specifications = [
    ["Medida do pneu", vehicle.tireSize],
    ["Óleo do motor", vehicle.engineOil],
    ["Óleo do câmbio", vehicle.transmissionOil],
    ["Fluido de freio", vehicle.brakeFluid],
    ["Filtro de óleo", vehicle.oilFilter],
    ["Filtro de ar", vehicle.airFilter],
    ["Filtro de combustível", vehicle.fuelFilter],
    ["Filtro do ar-condicionado", vehicle.cabinFilter]
  ];
  printDocument(`Ficha do veículo - ${vehicleTitle(vehicle)}`, `
    <section class="print-info">
      <div><small>Veículo</small><strong>${escapeHtml(vehicleTitle(vehicle))}</strong></div>
      <div><small>Placa</small><strong>${escapeHtml(vehicle.plate || "Não informada")}</strong></div>
      <div><small>Ano</small><strong>${escapeHtml(vehicle.year || "Não informado")}</strong></div>
      <div><small>Quilometragem</small><strong>${escapeHtml(vehicle.odometer || "Não informada")}</strong></div>
      <div><small>Local</small><strong>${escapeHtml(vehicle.location || "Não informado")}</strong></div>
      <div><small>Situacao</small><strong>${escapeHtml(vehicle.status || "Ativo")}</strong></div>
    </section>
    <section class="print-notes"><h3>Especificações</h3><table class="print-table"><tbody>${specifications.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value || "Não informado")}</td></tr>`).join("")}</tbody></table></section>
    <section class="print-notes"><h3>Últimos checklists</h3>${checklistItems.length ? `<table class="print-table"><thead><tr><th>Data</th><th>Motorista</th><th>KM</th><th>Observações</th></tr></thead><tbody>${checklistItems.slice(0, 10).map((item) => `<tr><td>${escapeHtml(formatDate(item.date))}</td><td>${escapeHtml(item.driver || "—")}</td><td>${escapeHtml(item.odometer || "—")}</td><td>${escapeHtml(item.notes || "—")}</td></tr>`).join("")}</tbody></table>` : "<p>Nenhum checklist registrado.</p>"}</section>
    <section class="print-notes"><h3>Manutenções</h3>${maintenanceItems.length ? `<table class="print-table"><thead><tr><th>Data</th><th>Serviço</th><th>Observações</th></tr></thead><tbody>${maintenanceItems.slice(0, 10).map((item) => `<tr><td>${escapeHtml(formatDate(item.date))}</td><td>${escapeHtml(item.title || "Manutenção")}</td><td>${escapeHtml(item.notes || "—")}</td></tr>`).join("")}</tbody></table>` : "<p>Nenhuma manutenção registrada.</p>"}</section>`);
}

function printDocument(title, body) {
  const printWindow = window.open("", "_blank", "width=900,height=700");
  if (!printWindow) {
    showToast("Permita pop-ups para exportar a ficha.", true);
    return;
  }
  printWindow.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    body{font-family:Segoe UI,sans-serif;color:#1d2b27;margin:28px;font-size:12px}h1{font-size:22px;margin:0 0 20px}.print-info{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:18px}.print-info div{border:1px solid #dce3dd;border-radius:8px;padding:10px}.print-info small{display:block;color:#74817b;margin-bottom:5px}.print-info strong{font-size:12px}.print-table{width:100%;border-collapse:collapse;margin:10px 0}.print-table th,.print-table td{border:1px solid #aeb8b1;padding:7px;text-align:left}.print-table th{background:#dce6cc}.print-attention{background:#fff3dc;color:#9a2d25;font-weight:bold}.print-notes{margin-top:16px}.print-notes h3{margin:0 0 8px}@media print{body{margin:12mm}.print-info{break-inside:avoid}}
  </style></head><body><h1>${escapeHtml(title)}</h1>${body}<script>window.onload=()=>window.print()<\\/script></body></html>`);
  printWindow.document.close();
}

function fieldsFor(kind) {
  const vehicles = activeRecords("vehicle");
  const vehicleOptions = vehicles.map((vehicle) => ({
    value: vehicle.id,
    label: `${vehicleTitle(vehicle)}${vehicle.location ? ` · ${vehicle.location}` : ""}`
  }));
  const vehicleField = { name: "vehicleId", label: "Veículo", type: "select", required: true, options: vehicleOptions, span: 2 };
  const checklistVehicleField = {
    ...vehicleField,
    options: vehicles.map((vehicle) => ({
      value: vehicle.id,
      label: [vehicleTitle(vehicle), vehicle.plate, vehicle.location].filter(Boolean).join(" · ")
    }))
  };
  const fuelVehicleField = { ...vehicleField, label: "Carro", span: 1 };
  const checklistStatusOptions = [
    { value: "ok", label: "Em ordem" },
    { value: "attention", label: "Precisa verificar" }
  ];
  const fieldSets = {
    vehicle: [
      { name: "location", label: "Local", placeholder: "Ex.: Filial Centro", required: true },
      { name: "status", label: "Situação", type: "select", options: ["Ativo", "Em manutenção", "Inativo"].map((value) => ({ value, label: value })) },
      { name: "brand", label: "Marca", placeholder: "Ex.: Toyota" },
      { name: "model", label: "Modelo", placeholder: "Ex.: Corolla" },
      { name: "year", label: "Ano", type: "number", min: 1900, max: 2100 },
      { name: "plate", label: "Placa", placeholder: "ABC1D23" },
      { name: "odometer", label: "Quilometragem (km)", type: "number", min: 0 },
      { name: "tireSize", label: "Medida do pneu", placeholder: "Ex.: 205/55 R16", span: 2 },
      { name: "engineOil", label: "Óleo do motor", placeholder: "Ex.: especificação e viscosidade" },
      { name: "transmissionOil", label: "Óleo do câmbio", placeholder: "Ex.: especificação recomendada" },
      { name: "brakeFluid", label: "Fluido de freio", placeholder: "Ex.: DOT 3, DOT 4 ou especificação recomendada" },
      { name: "oilFilter", label: "Filtro de óleo", placeholder: "Código ou especificação" },
      { name: "airFilter", label: "Filtro de ar do motor", placeholder: "Código ou especificação" },
      { name: "fuelFilter", label: "Filtro de combustível", placeholder: "Código ou especificação" },
      { name: "cabinFilter", label: "Filtro do ar-condicionado", placeholder: "Código ou especificação" },
      { name: "ignitionCable", label: "Cabos e Velas", placeholder: "Código ou especificação" },
      { name: "sparkPlug", label: "Pastilhas de Freio", placeholder: "Código ou especificação" },
      { name: "notes", label: "Observações", type: "textarea", span: 2 }
    ],
    checklist: [
      { name: "date", label: "Data", type: "date", required: true },
      checklistVehicleField,
      { name: "driver", label: "Motorista", placeholder: "Nome do motorista", required: true },
      { name: "odometer", label: "KM atual", type: "number", min: 0, required: true },
      { name: "estimatedLocation", label: "Local estimado", placeholder: "Ex.: Filial Centro", required: true },
      { name: "oilLevel", label: "Nível do óleo", type: "select", options: checklistStatusOptions, required: true },
      { name: "coolant", label: "Arrefecimento", type: "select", options: checklistStatusOptions, required: true },
      { name: "washerFluid", label: "Água do para-brisa", type: "select", options: checklistStatusOptions, required: true },
      { name: "tires", label: "Pneus", type: "select", options: checklistStatusOptions, required: true },
      { name: "spareTire", label: "Estepe", type: "select", options: checklistStatusOptions, required: true },
      { name: "spareKit", label: "Kit estepe", type: "select", options: checklistStatusOptions, required: true },
      { name: "windows", label: "Vidros", type: "select", options: checklistStatusOptions, required: true },
      { name: "notes", label: "Observações", type: "textarea", span: 2 }
    ],
    maintenance: [
      { name: "title", label: "Serviço", placeholder: "Ex.: Troca de óleo", required: true, span: 2 },
      vehicleField,
      { name: "status", label: "Situação", type: "select", options: [{ value: "identified", label: "Manutenção identificada" }, { value: "completed", label: "Serviço realizado" }], span: 2 },
      { name: "identifiedDate", label: "Data em que foi identificada", type: "date" },
      { name: "date", label: "Data da realização", type: "date" },
      { name: "odometer", label: "Quilometragem (km)", type: "number", min: 0 },
      { name: "cost", label: "Valor total (R$)", type: "number", step: "0.01", min: 0 },
      { name: "partsCost", label: "Peças (R$)", type: "number", step: "0.01", min: 0 },
      { name: "laborCost", label: "Mão de obra (R$)", type: "number", step: "0.01", min: 0 },
      { name: "notes", label: "Observações", type: "textarea", span: 2 }
    ],
    fuel: [
      { name: "date", label: "Data", type: "date", required: true },
      { name: "time", label: "Hora", type: "time24" },
      fuelVehicleField,
      { name: "driver", label: "Motorista", placeholder: "Nome do motorista" },
      { name: "odometer", label: "KM", type: "number", min: 0 },
      { name: "liters", label: "Litros", type: "number", step: "0.01", min: 0 },
      { name: "pricePerLiter", label: "Preço por litro (R$)", type: "number", step: "0.001", min: 0 },
      { name: "total", label: "Total (R$)", type: "number", step: "0.01", min: 0, readOnly: true },
      { name: "station", label: "Posto", placeholder: "Nome do posto" },
      { name: "cnpj", label: "CNPJ", placeholder: "00.000.000/0000-00", maxLength: 18 },
      { name: "city", label: "Cidade", placeholder: "Cidade" },
      { name: "state", label: "Estado", placeholder: "UF" }
    ],
    expense: [
      { name: "description", label: "Descrição", placeholder: "Ex.: Pedágio", required: true, span: 2 },
      vehicleField,
      { name: "category", label: "Categoria", type: "select", options: ["Pedágio", "Seguro", "Imposto", "Estacionamento", "Lavagem", "Outros"].map((value) => ({ value, label: value })) },
      { name: "date", label: "Data", type: "date", required: true },
      { name: "amount", label: "Valor (R$)", type: "number", step: "0.01", min: 0, required: true },
      { name: "notes", label: "Observações", type: "textarea", span: 2 }
    ],
    document: [
      { name: "title", label: "Documento", placeholder: "Ex.: Licenciamento anual", required: true, span: 2 },
      vehicleField,
      { name: "expiryDate", label: "Data de vencimento", type: "date" },
      { name: "notes", label: "Observações", type: "textarea", span: 2 }
    ]
  };
  return fieldSets[kind];
}

function renderField(field, record) {
  const value = record[field.name] ?? "";
  const required = field.required ? "required" : "";
  const type = field.type || "text";
  let control;
  if (type === "select") {
    const options = field.options || [];
    control = `<select name="${field.name}" ${required}><option value="">Selecione</option>${options.map((option) => {
      const normalized = typeof option === "string" ? { value: option, label: option } : option;
      return `<option value="${escapeHtml(normalized.value)}" ${String(value) === String(normalized.value) ? "selected" : ""}>${escapeHtml(normalized.label)}</option>`;
    }).join("")}</select>`;
  } else if (type === "textarea") {
    control = `<textarea name="${field.name}" ${required} placeholder="${escapeHtml(field.placeholder || "")}">${escapeHtml(value)}</textarea>`;
  } else if (type === "time24") {
    control = `<input name="${field.name}" type="text" value="${escapeHtml(value)}" placeholder="HH:mm:ss" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]" maxlength="8" autocomplete="off" ${required}>`;
  } else if (type === "date") {
    const displayValue = value ? formatDate(value) : "";
    control = `<div class="date-control">
      <input type="text" data-date-display="${field.name}" value="${escapeHtml(displayValue)}" placeholder="dd.Mmm.yy" pattern="[0-9]{2}\\.[A-Za-z]{3}\\.[0-9]{2}" autocomplete="off" ${required}>
      <button class="date-picker-button" type="button" data-open-date-picker="${field.name}" aria-label="Abrir calendário: ${escapeHtml(field.label)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="16" rx="2"/><path d="M7.5 3v4M16.5 3v4M4 9.5h16"/></svg>
      </button>
      <input class="native-date-picker" type="date" name="${field.name}" data-date-native value="${escapeHtml(value)}" tabindex="-1" aria-hidden="true">
    </div>`;
  } else {
    const attributes = [
      required,
      field.min !== undefined ? `min="${field.min}"` : "",
      field.max !== undefined ? `max="${field.max}"` : "",
      field.step ? `step="${field.step}"` : "",
      field.readOnly ? "readonly" : "",
      field.maxLength ? `maxlength="${field.maxLength}"` : "",
      field.placeholder ? `placeholder="${escapeHtml(field.placeholder)}"` : ""
    ].filter(Boolean).join(" ");
    control = `<input name="${field.name}" type="${type}" value="${escapeHtml(value)}" ${attributes}>`;
  }
  return `<div class="form-field ${field.span === 2 ? "span-2" : ""}"><label>${escapeHtml(field.label)}</label>${control}</div>`;
}

function openRecordDialog(kind, record = null, defaults = {}, titleOverride = null) {
  editingId = record?.id || null;
  dialogKind = kind;
  pendingVehicleSlot = kind === "vehicle" ? (record?.slot || nextVehicleSlot()) : null;
  const title = titleOverride || (record ? (kind === "vehicle" ? "Editar ficha do veículo" : `Editar ${TYPES[kind].label.toLowerCase()}`) : TYPES[kind].title);
  document.querySelector("#record-eyebrow").textContent = kind === "vehicle" ? "FICHA DO VEÍCULO" : TYPES[kind].label.toUpperCase();
  document.querySelector("#record-title").textContent = title;
  const initial = {
    date: defaults.status === "identified" ? "" : localDateString(),
    identifiedDate: localDateString(),
    status: kind === "maintenance" ? "completed" : "Ativo",
    category: "Outros",
    location: "",
    ...Object.fromEntries(Object.entries(defaults).filter(([, value]) => value !== undefined)),
    ...(record || {}),
    ...(kind === "fuel" && record?.cnpj ? { cnpj: formatCnpjValue(record.cnpj) } : {})
  };
  recordDialog.classList.toggle("checklist-modal", kind === "checklist");
  const fields = fieldsFor(kind);
  if (kind === "checklist") {
    const checklistNames = new Set(["oilLevel", "coolant", "washerFluid", "tires", "spareTire", "spareKit", "windows"]);
    const topFields = fields.filter((field) => !checklistNames.has(field.name) && field.name !== "notes");
    const checklistFields = fields.filter((field) => checklistNames.has(field.name));
    const notesField = fields.find((field) => field.name === "notes");
    document.querySelector("#record-fields").innerHTML = `
      <div class="form-grid checklist-top-fields">${topFields.map((field) => renderField(field, initial)).join("")}</div>
      <div class="checklist-items-heading"><span>Itens para analisar</span><span>Situação</span></div>
      <div class="checklist-items">${checklistFields.map((field) => renderField(field, initial)).join("")}</div>
      ${notesField ? renderField(notesField, initial) : ""}`;
  } else {
    document.querySelector("#record-fields").innerHTML = fields.map((field) => renderField(field, initial)).join("");
  }
  recordDialog.showModal();
}

function saveRecord(formData) {
  const kind = dialogKind;
  if (!kind) {
    showToast("Não foi possível identificar o tipo de registro.", true);
    return false;
  }
  const existing = editingId ? records.find((record) => record.id === editingId) : null;
  const values = {};
  for (const [key, value] of formData.entries()) {
    values[key] = value;
  }
  if (kind === "checklist") {
    values.estimatedLocation = values.estimatedLocation?.trim();
    if (!values.estimatedLocation) {
      showToast("Informe o local estimado do veículo.", true);
      return false;
    }
    if (!records.some((record) => record.kind === "vehicle" && record.id === values.vehicleId)) {
      showToast("Selecione um veículo válido para o checklist.", true);
      return false;
    }
  }
  if (kind === "maintenance") {
    if (values.status === "identified" && !values.identifiedDate) {
      showToast("Informe a data em que a manutenção foi identificada.", true);
      return false;
    }
    if (values.status === "completed" && !values.date) {
      showToast("Informe a data em que o serviço foi realizado.", true);
      return false;
    }
  }
  ["year", "odometer", "cost", "partsCost", "laborCost", "liters", "pricePerLiter", "total", "amount"].forEach((key) => {
    if (values[key] !== undefined && values[key] !== "") values[key] = Number(values[key]);
  });
  if (kind === "fuel" && values.liters !== "" && values.pricePerLiter !== "") {
    values.total = Number((values.liters * values.pricePerLiter).toFixed(2));
  }
  if (kind === "maintenance" && !values.cost && (values.partsCost || values.laborCost)) {
    values.cost = Number((Number(values.partsCost || 0) + Number(values.laborCost || 0)).toFixed(2));
  }
  const updatedAt = new Date().toISOString();
  const updated = {
    ...(existing || {}),
    ...values,
    id: existing?.id || crypto.randomUUID(),
    kind,
    slot: existing?.slot ?? (kind === "vehicle" ? pendingVehicleSlot : null),
    updatedAt,
    isDeleted: false
  };
  if (existing) records = records.map((record) => record.id === existing.id ? updated : record);
  else records.push(updated);
  if (kind === "checklist") {
    records = records.map((record) => record.kind === "vehicle" && record.id === values.vehicleId
      ? { ...record, odometer: values.odometer, location: values.estimatedLocation, updatedAt }
      : record);
  }
  persistRecords();
  render();
  scheduleSync();
  showToast(existing ? "Registro atualizado." : "Registro salvo.");
  return true;
}

function nextVehicleSlot() {
  return records
    .filter((record) => record.kind === "vehicle")
    .reduce((highest, record) => Math.max(highest, Number(record.slot) || 0), 0) + 1;
}

function deleteRecord(id) {
  const item = records.find((record) => record.id === id);
  if (!item || item.kind === "vehicle") return;
  if (!window.confirm(`Excluir este registro de ${TYPES[item.kind].label.toLowerCase()}?`)) return;
  records = records.map((record) => record.id === id
    ? { ...record, isDeleted: true, updatedAt: new Date().toISOString() }
    : record);
  persistRecords();
  render();
  scheduleSync();
  showToast("Registro excluído.");
}

function archiveVehicle(id) {
  const vehicle = records.find((record) => record.kind === "vehicle" && record.id === id && !record.isDeleted);
  if (!vehicle) return;
  const name = vehicleTitle(vehicle);
  const confirmed = window.confirm(
    `Arquivar ${name}? O veículo sairá da frota ativa, mas o histórico de manutenções, abastecimentos, despesas e documentos será preservado.`
  );
  if (!confirmed) return;
  records = records.map((record) => record.id === id
    ? { ...record, isDeleted: true, updatedAt: new Date().toISOString() }
    : record);
  persistRecords();
  if (selectedVehicleId === id) selectedVehicleId = null;
  render();
  scheduleSync();
  showToast(`${name} foi arquivado. O histórico foi preservado.`);
}

function selectView(view) {
  selectedVehicleId = null;
  currentView = view;
  render();
  main.focus({ preventScroll: true });
}

function openCloudDialog() {
  const config = readCloudConfig();
  document.querySelector("#supabase-url").value = config.url || "";
  document.querySelector("#supabase-key").value = config.key || "";
  document.querySelector("#signed-in-panel").hidden = !currentUser;
  document.querySelector("#cloud-setup").hidden = Boolean(currentUser);
  document.querySelector("#account-email").textContent = currentUser?.email || "";
  document.querySelector("#cloud-message").textContent = "";
  document.querySelector("#cloud-message").classList.remove("error");
  setAuthMode("login");
  cloudDialog.showModal();
}

function readCloudConfig() {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}");
  } catch (error) {
    console.error("A configuração de sincronização local está inválida.", error);
    return {};
  }
}

function saveCloudConfig() {
  const url = document.querySelector("#supabase-url").value.trim().replace(/\/+$/, "");
  const key = document.querySelector("#supabase-key").value.trim();
  if (!url || !key || !/^https:\/\/[^/]+$/i.test(url)) {
    setCloudMessage("Informe uma URL HTTPS válida e a chave pública do projeto.", true);
    return false;
  }
  localStorage.setItem(CONFIG_KEY, JSON.stringify({ url, key }));
  cloudClient = null;
  cloudClientSignature = "";
  setCloudMessage("Configuração salva neste aparelho.");
  return true;
}

async function getCloudClient() {
  const config = readCloudConfig();
  if (!config.url || !config.key) throw new Error("Configure a URL e a chave pública do Supabase primeiro.");
  const signature = `${config.url}|${config.key}`;
  if (cloudClient && cloudClientSignature === signature) return cloudClient;
  const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
  cloudClient = createClient(config.url, config.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  cloudClientSignature = signature;
  return cloudClient;
}

function setCloudMessage(message, isError = false) {
  const element = document.querySelector("#cloud-message");
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function setAuthMode(mode) {
  authMode = mode;
  document.querySelector("#auth-submit").textContent = mode === "signup" ? "Criar conta" : "Entrar";
  document.querySelector("#signup-button").textContent = mode === "signup" ? "Já tenho conta" : "Criar conta";
  document.querySelector("#account-password").autocomplete = mode === "signup" ? "new-password" : "current-password";
}

async function handleAuth(event) {
  event.preventDefault();
  if (!saveCloudConfig()) return;
  setCloudMessage(authMode === "signup" ? "Criando conta..." : "Conectando...");
  try {
    const client = await getCloudClient();
    const email = document.querySelector("#account-email-input").value.trim();
    const password = document.querySelector("#account-password").value;
    const result = authMode === "signup"
      ? await client.auth.signUp({ email, password })
      : await client.auth.signInWithPassword({ email, password });
    if (result.error) throw result.error;
    if (result.data.session) {
      await activateUser(result.data.session.user);
      cloudDialog.close();
      showToast("Conta conectada. Sincronização ativada.");
      await syncNow();
    } else {
      setCloudMessage("Conta criada. Verifique seu e-mail para confirmar o cadastro e depois entre.");
    }
  } catch (error) {
    console.error("Falha na autenticação Supabase.", error);
    setCloudMessage(error.message || "Não foi possível conectar. Confira os dados e tente novamente.", true);
  }
}

async function activateUser(user) {
  if (!user?.id) return;
  if (activeUserId !== user.id) {
    const previousUserId = activeUserId;
    const previousRecords = records;
    if (previousUserId) persistRecords();
    activeUserId = user.id;
    localStorage.setItem(ACTIVE_USER_KEY, activeUserId);
    const userStoreKey = `${STORAGE_PREFIX}${activeUserId}`;
    if (localStorage.getItem(userStoreKey)) {
      records = loadRecords(userStoreKey);
    } else {
      records = previousUserId ? defaultVehicles() : previousRecords;
    }
    persistRecords();
    render();
  }
  currentUser = user;
  setSyncState("syncing", "Conectando...");
  document.querySelector("#signed-in-panel").hidden = false;
  document.querySelector("#cloud-setup").hidden = true;
  document.querySelector("#account-email").textContent = user.email || "";
  await subscribeToFleet(user.id);
}

async function restoreSession() {
  const config = readCloudConfig();
  if (!config.url || !config.key) return;
  try {
    const client = await getCloudClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session?.user) {
      await activateUser(data.session.user);
      await syncNow();
    }
  } catch (error) {
    console.error("Não foi possível restaurar a sessão de sincronização.", error);
    setSyncState("error", "Nuvem indisponível");
  }
}

async function subscribeToFleet(userId) {
  if (cloudChannel) {
    await cloudClient.removeChannel(cloudChannel);
    cloudChannel = null;
  }
  cloudChannel = cloudClient
    .channel(`fleet-${userId}`)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "fleet_items",
      filter: `owner_id=eq.${userId}`
    }, () => scheduleSync(250))
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        setSyncState("error", "Falha na sincronização");
      }
    });
}

function scheduleSync(delay = 800) {
  if (!currentUser || !navigator.onLine) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncNow().catch((error) => {
      console.error("Falha ao sincronizar a frota.", error);
      setSyncState("error", "Falha na sincronização");
    });
  }, delay);
}

function recordFromRow(row) {
  return normalizeRecords([{
    ...(row.data || {}),
    id: row.id,
    kind: row.kind,
    slot: row.slot,
    updatedAt: row.updated_at,
    isDeleted: row.is_deleted
  }])[0];
}

function rowFromRecord(record, ownerId) {
  const { id, kind, slot, updatedAt, isDeleted, ...data } = record;
  return {
    owner_id: ownerId,
    id,
    kind,
    slot,
    data,
    updated_at: updatedAt,
    is_deleted: Boolean(isDeleted)
  };
}

function mergeRecords(localRecords, remoteRecords) {
  const map = new Map();
  [...remoteRecords, ...localRecords].forEach((record) => {
    const previous = map.get(record.id);
    if (!previous || new Date(record.updatedAt || 0) > new Date(previous.updatedAt || 0)) {
      map.set(record.id, record);
    }
  });
  return [...map.values()];
}

async function syncNow() {
  if (!currentUser || !navigator.onLine) {
    if (!navigator.onLine) setSyncState("", "Sem conexão");
    return;
  }
  if (isSyncing) {
    syncAgain = true;
    return;
  }
  isSyncing = true;
  setSyncState("syncing", "Sincronizando...");
  try {
    const client = await getCloudClient();
    const { data: remoteRows, error: fetchError } = await client
      .from("fleet_items")
      .select("id,kind,slot,data,updated_at,is_deleted");
    if (fetchError) throw fetchError;
    const remoteRecords = (remoteRows || []).map(recordFromRow);
    const merged = mergeRecords(records, remoteRecords);
    const remoteById = new Map(remoteRecords.map((record) => [record.id, record]));
    const dirtyRows = merged
      .filter((record) => {
        const remote = remoteById.get(record.id);
        return !remote || new Date(record.updatedAt || 0) > new Date(remote.updatedAt || 0);
      })
      .map((record) => rowFromRecord(record, currentUser.id));
    if (dirtyRows.length) {
      const { error: saveError } = await client
        .from("fleet_items")
        .upsert(dirtyRows, { onConflict: "owner_id,id" });
      if (saveError) throw saveError;
    }
    records = merged;
    persistRecords();
    render();
    updateLastSynced();
    setSyncState("synced", "Sincronizado");
  } catch (error) {
    console.error("Falha ao sincronizar os registros da frota.", error);
    setSyncState("error", "Falha na sincronização");
    showToast(error.message || "Falha ao sincronizar. Seus dados locais foram mantidos.", true);
    throw error;
  } finally {
    isSyncing = false;
    if (syncAgain) {
      syncAgain = false;
      scheduleSync(100);
    }
  }
}

document.querySelectorAll(".nav-link").forEach((button) => {
  button.addEventListener("click", () => selectView(button.dataset.view));
});

main.addEventListener("click", (event) => {
  const addButton = event.target.closest("[data-add]");
  if (addButton) {
    openRecordDialog(addButton.dataset.add, null, {
      status: addButton.dataset.status,
      vehicleId: addButton.dataset.vehicleId
    });
    return;
  }
  const goButton = event.target.closest("[data-go]");
  if (goButton) {
    selectView(goButton.dataset.go);
    return;
  }
  const openVehicleButton = event.target.closest("[data-open-vehicle]");
  if (openVehicleButton) {
    selectedVehicleId = openVehicleButton.dataset.openVehicle;
    render();
    main.focus({ preventScroll: true });
    return;
  }
  const toggleExportButton = event.target.closest('[data-action="toggle-checklist-export"]');
  if (toggleExportButton) {
    const periodFields = document.querySelector("#checklist-export-period");
    const isExpanded = toggleExportButton.getAttribute("aria-expanded") === "true";
    periodFields.hidden = isExpanded;
    toggleExportButton.setAttribute("aria-expanded", String(!isExpanded));
    if (!isExpanded) document.querySelector("#checklist-period-start").focus();
    return;
  }
  if (event.target.closest('[data-action="export-checklists"]')) {
    const start = document.querySelector("#checklist-period-start")?.value;
    const end = document.querySelector("#checklist-period-end")?.value;
    if (!start || !end) {
      showToast("Selecione as duas datas do período.", true);
      return;
    }
    if (start > end) {
      showToast("A data inicial não pode ser maior que a final.", true);
      return;
    }
    const items = activeRecords("checklist")
      .filter((item) => item.date >= start && item.date <= end)
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    exportChecklistsXlsx(items);
    return;
  }
  const printChecklistButton = event.target.closest('[data-action="print-checklist"]');
  if (printChecklistButton) {
    const item = records.find((record) => record.id === printChecklistButton.dataset.id);
    if (item) openChecklistPrint(item);
    return;
  }
  const printVehicleButton = event.target.closest('[data-action="print-vehicle"]');
  if (printVehicleButton) {
    const vehicle = records.find((record) => record.id === printVehicleButton.dataset.id);
    if (vehicle) openVehiclePdf(vehicle);
    return;
  }
  const actionButton = event.target.closest("[data-action]");
  if (!actionButton) return;
  const item = records.find((record) => record.id === actionButton.dataset.id);
  if (!item) return;
  if (actionButton.dataset.action === "edit") openRecordDialog(item.kind, item);
  if (actionButton.dataset.action === "complete" && item.kind === "maintenance" && item.status === "identified") {
    openRecordDialog(item.kind, {
      ...item,
      status: "completed",
      date: item.date || localDateString()
    }, {}, "Concluir manutenção");
  }
  if (actionButton.dataset.action === "delete") {
    if (item.kind === "vehicle") archiveVehicle(item.id);
    else deleteRecord(item.id);
  }
});

recordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const dateFields = Array.from(recordForm.querySelectorAll("[data-date-display]"));
  const firstInvalidDate = dateFields.find((field) => !syncDateField(field));
  if (firstInvalidDate) {
    showToast("Confira as datas. Use o formato dd.Mmm.yy.", true);
    firstInvalidDate.focus();
    return;
  }
  if (saveRecord(new FormData(recordForm))) recordDialog.close();
});

recordForm.addEventListener("input", (event) => {
  const dateField = event.target.closest("[data-date-display]");
  if (dateField) syncDateField(dateField);
  if (dialogKind === "fuel" && event.target.name === "time") formatTimeInput(event.target);
  if (dialogKind === "fuel" && event.target.name === "cnpj") formatCnpjInput(event.target);
  if (dialogKind === "fuel" && ["liters", "pricePerLiter"].includes(event.target.name)) {
    const liters = recordForm.querySelector('[name="liters"]').value;
    const pricePerLiter = recordForm.querySelector('[name="pricePerLiter"]').value;
    if (liters !== "" && pricePerLiter !== "") {
      recordForm.querySelector('[name="total"]').value = (Number(liters) * Number(pricePerLiter)).toFixed(2);
    }
  }
});

recordForm.addEventListener("change", (event) => {
  const picker = event.target.closest("[data-date-native]");
  if (!picker) return;
  const displayField = picker.closest(".date-control").querySelector("[data-date-display]");
  displayField.value = picker.value ? formatDate(picker.value) : "";
  syncDateField(displayField);
});

recordForm.addEventListener("click", (event) => {
  const button = event.target.closest("[data-open-date-picker]");
  if (!button) return;
  const picker = button.closest(".date-control").querySelector("[data-date-native]");
  if (typeof picker.showPicker === "function") picker.showPicker();
  else picker.click();
});

document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.close}`).close());
});

document.querySelector("#settings-button").addEventListener("click", openCloudDialog);
document.querySelector("#save-cloud-config").addEventListener("click", async () => {
  if (!saveCloudConfig()) return;
  try {
    await getCloudClient();
    setCloudMessage("Projeto conectado. Entre ou crie uma conta para sincronizar.");
  } catch (error) {
    console.error("Falha ao validar a configuração Supabase.", error);
    setCloudMessage(error.message || "Não foi possível carregar o cliente de sincronização.", true);
  }
});

document.querySelector("#auth-form").addEventListener("submit", handleAuth);
document.querySelector("#signup-button").addEventListener("click", () => {
  setAuthMode(authMode === "signup" ? "login" : "signup");
});
document.querySelector("#signout-button").addEventListener("click", async () => {
  try {
    const client = await getCloudClient();
    const { error } = await client.auth.signOut();
    if (error) throw error;
    currentUser = null;
    if (cloudChannel) await client.removeChannel(cloudChannel);
    cloudChannel = null;
    setSyncState("", "Modo local");
    cloudDialog.close();
    showToast("Sessão encerrada. Os dados permanecem neste aparelho.");
  } catch (error) {
    console.error("Falha ao encerrar a sessão.", error);
    setCloudMessage(error.message || "Não foi possível encerrar a sessão.", true);
  }
});

window.addEventListener("online", () => {
  if (currentUser) scheduleSync(100);
  else setSyncState("", "Modo local");
});
window.addEventListener("offline", () => setSyncState("", "Sem conexão"));

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  document.querySelector("#install-button").hidden = false;
});
document.querySelector("#install-button").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  document.querySelector("#install-button").hidden = true;
});

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./sw.js").catch((error) => {
    console.error("Não foi possível registrar o modo instalável.", error);
  });
}

render();
restoreSession();
