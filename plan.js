/* Reglas de presupuesto en centavos. Sin red, pagos ni dependencias externas. */
// Proyección derivada: conserva los movimientos originales y explica las coberturas.
function coverEnvelopeDeficits(raw, cash, saved) {
  const buckets = { ...raw, emergency: Math.max(raw.emergency, Math.max(0, saved)) }, transfers = [];
  // Un respaldo antiguo puede haber dejado ahorro real fuera de los apartados.
  // Eso no convierte el dinero de otra cuenta en efectivo libre para cubrir gastos.
  let unassigned = Math.max(0, cash - Object.values(buckets).reduce((n, x) => n + x, 0));
  const takeFlexible = (to, needed) => {
    for (const from of ['fun', 'emergency']) {
      if (from === to || needed <= 0) continue;
      const floor = from === 'emergency' ? Math.max(0, saved) : 0;
      const amount = Math.min(needed, Math.max(0, buckets[from] - floor));
      if (!amount) continue;
      buckets[from] -= amount; needed -= amount;
      transfers.push({ from, to, amount });
    }
    return needed;
  };
  for (const key of ['food', 'essentials', 'services', 'debt', 'offering', 'fun', 'emergency']) {
    if (buckets[key] >= 0) continue;
    const deficit = -buckets[key]; buckets[key] = 0;
    const free = Math.min(deficit, unassigned);
    if (free) { unassigned -= free; transfers.push({ from: 'unassigned', to: key, amount: free }); }
    takeFlexible(key, deficit - free);
  }
  // Conciliaciones, préstamos y adelantos también pueden reducir el efectivo que respalda el plan.
  const gap = Math.max(0, Object.values(buckets).reduce((n, x) => n + x, 0) - cash);
  const shortfall = takeFlexible('balance', gap);
  return { buckets, transfers, shortfall, unassigned: Math.max(0, cash - Object.values(buckets).reduce((n, x) => n + x, 0)) };
}
function envelopePlan() { return coverEnvelopeDeficits(rawEnvelopeTotals(), totals().cash, savingsBalance()); }
function envelopeTotals() { return envelopePlan().buckets; }
function budgetBucketName(key) {
  return { food: 'Comida U', essentials: 'Necesidades', services: 'Servicios', debt: 'Deudas', offering: 'Ofrenda', fun: 'Salidas', emergency: 'Emergencia pendiente de transferir', unassigned: 'Dinero sin asignar', balance: 'Saldo registrado' }[key] || key;
}
function coverageMarkup(plan) {
  const rows = plan.transfers.map(t => `<li>${esc(budgetBucketName(t.from))} → ${esc(budgetBucketName(t.to))}: <b>${t.from === 'emergency' ? guardedAmount(t.amount) : dol(t.amount)}</b></li>`).join('');
  return `${plan.shortfall ? `<div class="notice danger"><span><b>Falta cubrir ${dol(plan.shortfall)}.</b> No alcanza el dinero para respaldar todos los apartados protegidos. Revisa el saldo y los movimientos; no uses cobros ajenos ni cuentes un ingreso que todavía no llegó. Los próximos ingresos propios cubrirán este faltante antes de repartir el resto, después de reservar la ofrenda que corresponda.</span></div>` : ''}
    ${rows ? `<details class="card" style="margin-top:10px"><summary>Cobertura de excesos y diferencias</summary><p class="tip">Estas reasignaciones muestran cómo queda tu presupuesto con el dinero registrado. No son gastos adicionales ni transferencias bancarias.</p><ul class="small" style="padding-left:18px;line-height:1.6">${rows}</ul><p class="tip">Se usa primero dinero sin asignar, luego Salidas y al final Emergencia pendiente de transferir. Las reservas protegidas y el ahorro ya transferido no se usan como fuente.</p></details>` : ''}`;
}
function expenseCoveragePreview(category, amount) {
  const raw = rawEnvelopeTotals(), key = expenseBucket({ category, planVersion: 1 });
  raw[key] -= amount;
  return coverEnvelopeDeficits(raw, totals().cash - amount, savingsBalance());
}
function expenseBucket(m) {
  if (m.category === 'Ofrenda') return 'offering';
  if (m.category === 'Invitaciones') return 'fun';
  if (m.category === 'Comida U') return 'food';
  if (['Transporte', 'Necesidades'].includes(m.category) && m.planVersion === 1) return 'essentials';
  return 'fun'; // Mantiene el significado de los registros anteriores.
}
function offeringOutstanding() {
  return state.movements.reduce((n, m) => n +
    (m.type === 'income' && !m.earmarked ? (m.alloc?.offering || 0) :
      m.type === 'expense' && m.category === 'Ofrenda' ? -m.amount : 0), 0);
}
function essentialsWeekInfo(date = sd()) {
  const w = weekRange(date), snap = state.rebalance;
  const applies = snap && snap.date <= w.end;
  let before = applies ? (snap.alloc.essentials || 0) : (state.openingAlloc?.essentials || 0);
  let added = 0;
  if (applies && snap.date >= w.start) { added = Math.max(0, before); before = Math.min(0, before); }
  for (const m of state.movements) {
    if (!m.date || m.date > w.end || (applies && (m.created || 0) <= snap.created)) continue;
    const delta = m.type === 'income' && !m.earmarked ? (m.alloc?.essentials || 0) :
      m.type === 'expense' && expenseBucket(m) === 'essentials' ? -m.amount : 0;
    if (m.date < w.start) before += delta;
    else if (delta > 0) added += delta;
  }
  const funded = before + added;
  return { ...w, funded, need: Math.max(0, state.settings.essentialsWeekly - funded) };
}
function spendingRoom(date = sd()) {
  const b = envelopeTotals(), w = weekRange(date);
  const spent = state.movements.filter(m => m.type === 'expense' && expenseBucket(m) === 'fun' && m.date >= w.start && m.date <= w.end)
    .reduce((n, m) => n + m.amount, 0);
  const protectedCash = ['food', 'services', 'debt', 'essentials', 'offering'].reduce((n, k) => n + Math.max(0, b[k] || 0), 0)
    + Math.max(0, b.emergency - savingsBalance());
  const foodNeed = foodWeekInfo(date).need, essentialsNeed = essentialsWeekInfo(date).need;
  const room = Math.max(0, liquidBalance() - protectedCash - foodNeed - essentialsNeed);
  return { spent, available: Math.max(0, Math.min(b.fun, state.settings.funWeeklyCap - spent, room)),
    limit: state.settings.funWeeklyCap, foodNeed, essentialsNeed, b };
}
function displayPersonalPlan() {
  const p = spendingRoom(), pending = Math.max(0, offeringOutstanding()), sunday = weekRange(sd()).end;
  $('personalPlan').innerHTML = `<div class="card"><div class="hrow"><b>Disponible esta semana</b><strong class="${p.available ? 'positive' : 'danger-text'}">${dol(p.available)}</strong></div>
    <p class="tip">Para salidas y gustos. El apartado acumulado puede ser mayor: se aplica el menor entre ese apartado, el límite semanal restante y el efectivo después de proteger las otras reservas.</p>
    <p class="tip">Gastado en salidas y otros gustos: ${dol(p.spent)} de un tope de ${dol(p.limit)}. El disponible también respeta tus apartados y el efectivo propio.</p>
    ${p.foodNeed || p.essentialsNeed ? `<p class="tip danger-text">Falta cubrir esta semana: comida ${dol(p.foodNeed)} · necesidades ${dol(p.essentialsNeed)}.</p>` : ''}
    <p class="tip">Invitar es opcional. Si no alcanza este apartado, cada quien paga lo suyo. Espera 24 horas antes de una compra no necesaria.</p>
    </div>`;
  $('personalGoals').innerHTML = `<div class="card"><div class="hrow"><b>Ofrenda del domingo</b><strong>${dol(pending)}</strong></div>
    <p class="tip">Próximo domingo: ${dateNice(sunday)}. Reserva del 10 % por cada ingreso nuevo elegible registrado desde ${dateNice(state.settings.offeringStart)}. Lo pendiente se acumula aunque pase el domingo. No incluye préstamos, cobros de grupo ni ahorro recuperado.</p>
    <button type="button" class="outline" data-offering-pay ${pending <= 0 ? 'disabled' : ''}>Registrar lo que ya entregué</button>
    ${pending > Math.max(0, liquidBalance()) ? '<p class="tip danger-text">No hay suficiente efectivo propio para cubrir toda la reserva. Revisa los movimientos antes de entregar.</p>' : ''}
    <p class="tip">La app solo aparta y registra. Tú realizas la entrega. Una entrega no vuelve a descontarse del presupuesto de salidas.</p></div>
    <div class="card"><div class="hrow"><b>Primera meta de emergencia</b><strong>${dol(state.settings.emergencyGoal)}</strong></div>
    <p class="tip">Transferido a ahorro: ${guardedAmount(savingsBalance())} · Pendiente para la meta: ${guardedAmount(Math.max(0, state.settings.emergencyGoal - savingsBalance()))}.</p>
    <p class="tip">La meta es editable. Antes de invertir, cubre tus necesidades y forma una reserva que puedas usar sin vender inversiones.</p></div>`;
}
function prepareOfferingPayment() {
  const pending = Math.max(0, offeringOutstanding());
  if (!pending) return;
  showView('add'); setEntryMode('expense');
  $('expenseCategory').value = 'Ofrenda'; $('entryAmount').value = (pending / 100).toFixed(2);
  $('entryNote').value = 'Ofrenda entregada'; updateEntry();
}
function personalSettings() {
  const essentialsWeekly = moneyInput('essentialsWeekly'), funWeeklyCap = moneyInput('funWeeklyCap'), emergencyGoal = moneyInput('emergencyGoal');
  if (![essentialsWeekly, funWeeklyCap, emergencyGoal].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 999999999)) throw Error('Revisa necesidades, límite de salidas y meta de emergencia.');
  return { essentialsWeekly, funWeeklyCap, emergencyGoal };
}
async function markRecoveredSaving(id) {
  const m = state.movements.find(x => x.id === id && x.type === 'income' && !x.earmarked && !x.capitalReturn);
  if (!m || !confirm('¿Era ahorro tuyo que recuperaste, y no dinero nuevo? Se conserva el importe y el saldo. Cambiará su clasificación y se retirará su reserva de ofrenda, si existía.')) return;
  const previous = structuredClone(m);
  m.capitalReturn = true;
  m.source = 'Ahorro recuperado';
  if (m.alloc?.offering) { m.alloc.emergency = (m.alloc.emergency || 0) + m.alloc.offering; m.alloc.offering = 0; }
  if (!(await persist())) { Object.keys(m).forEach(k => delete m[k]); Object.assign(m, previous); return; }
  showToast('Clasificado como ahorro recuperado. El saldo y el importe no cambiaron.'); render();
}
