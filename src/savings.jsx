// savings.jsx — Move savings in GBP: live total, expected money, what-if amounts.
//
// Nothing here is hardcoded: balances come from the sheet on every sync,
// exchange rates from a public daily feed, and what the family types in
// (vacation payout, plans) lives in the synced state under `savings`.
// This repo is public, so never put real amounts in this file.

const SAV_RATE_KEY = 'pdash.fin.gbpRates';
const SAV_SYM = { GBP: '£', USD: '$', ILS: '₪' };

function savFmt(n, ccy) {
  return (n < 0 ? '−' : '') + (SAV_SYM[ccy || 'GBP'] || '') + Math.round(Math.abs(n)).toLocaleString('en-US');
}
function savNum(text) {
  const n = parseFloat(String(text).replace(/[^\d.]/g, ''));
  return isNaN(n) ? null : n;
}

// ───── Rates: how many USD / ILS one pound buys ─────
function savCachedRates() {
  try {
    const r = JSON.parse(localStorage.getItem(SAV_RATE_KEY));
    return r && r.USD > 0 && r.ILS > 0 ? r : null;
  } catch { return null; }
}
async function savFetchRates() {
  const feeds = [
    ['https://api.frankfurter.dev/v1/latest?base=GBP&symbols=USD,ILS', j => j.date],
    ['https://open.er-api.com/v6/latest/GBP', j => new Date(j.time_last_update_unix * 1000).toISOString().slice(0, 10)],
  ];
  for (const [url, dateOf] of feeds) {
    try {
      const r = await fetch(url);
      if (!r.ok) continue;
      const j = await r.json();
      if (!(j.rates && j.rates.USD > 0 && j.rates.ILS > 0)) continue;
      const out = { USD: j.rates.USD, ILS: j.rates.ILS, date: dateOf(j) };
      try { localStorage.setItem(SAV_RATE_KEY, JSON.stringify(out)); } catch {}
      return out;
    } catch {}
  }
  return null;
}

// ───── Sheet → the four savings accounts ─────
const SAV_ACCOUNTS = [
  { id: 'ibkr',   label: 'IBKR',         re: /ibkr|interactive ?brokers/i, color: '#0066CC' },
  { id: 'wise',   label: 'Wise',         re: /^wise\b/i,                   color: '#2E7D52' },
  { id: 'bank',   label: 'Bank account', bank: true,                       color: '#B5622B' },
  { id: 'caspit', label: 'Caspit',       re: /^caspit/i,                   color: '#7A57C0' },
];

function savAccounts(fin) {
  return SAV_ACCOUNTS.map(a => {
    const out = { ...a, amount: null, currency: 'ILS' };
    if (a.bank) {
      if (fin.cash && fin.cash.length) out.amount = fin.cash.reduce((s, c) => s + c.amount, 0);
      return out;
    }
    const row = (fin.investments || []).find(x => a.re.test(x.name));
    if (!row) return out;
    if (row.foreign) return { ...out, amount: row.foreign.amount, currency: row.foreign.currency };
    if (row.amountUSD) return { ...out, amount: row.amountUSD, currency: 'USD' };
    return { ...out, amount: row.amount };
  });
}

// The Tonkean row's label carries the payment still to come: "… | $1,234 (d/m/yy)"
function savSbcFromSheet(fin) {
  const rows = (fin.invTab && fin.invTab.display) || [];
  const row = rows.find(r => /tonkean/i.test(String(r[0])));
  const m = row && String(row[0]).match(/\$\s?([\d,]+(?:\.\d+)?)\s*\((\d{1,2})\/(\d{1,2})\/(\d{2,4})\)/);
  if (!m) return null;
  const year = m[4].length === 2 ? 2000 + Number(m[4]) : Number(m[4]);
  return { amount: savNum(m[1]), currency: 'USD', date: new Date(year, Number(m[3]) - 1, Number(m[2])) };
}

// ───── Vacation payout at the end of an Israeli job ─────
// Day value = monthly gross / 21.67 (5-day week). Exempt from National
// Insurance and health tax, so only income tax applies. Taxed here as if paid
// on top of one normal month, which is the cautious case: a yearly tax return
// may give part of it back. Monthly brackets, frozen through 2027; the last
// one includes the 3% surtax.
const SAV_IL_TAX = [[7010, .10], [10060, .14], [19000, .20], [25100, .31], [46690, .35], [60130, .47], [Infinity, .50]];
function savIncomeTax(income) {
  let tax = 0, from = 0;
  for (const [to, rate] of SAV_IL_TAX) {
    if (income > from) tax += (Math.min(income, to) - from) * rate;
    from = to;
  }
  return tax;
}
function savVacation(days, gross) {
  if (!(days > 0) || !(gross > 0)) return null;
  const before = Math.floor(days) * gross / 21.67;
  return { before, after: before - (savIncomeTax(gross + before) - savIncomeTax(gross)) };
}

// ───── Small inputs ─────
// Commits on blur/Enter so that typing doesn't push a save per keystroke.
function SavAmount({ value, currency, placeholder, label, onCommit }) {
  const show = value == null ? '' : Math.round(value).toLocaleString('en-US');
  const [draft, setDraft] = React.useState(show);
  React.useEffect(() => { setDraft(show); }, [show]);
  return (
    <span className="sav-amt-in">
      {SAV_SYM[currency] && <span>{SAV_SYM[currency]}</span>}
      <input
        inputMode="decimal"
        aria-label={label}
        placeholder={placeholder || '0'}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => { const n = savNum(draft); setDraft(n == null ? '' : Math.round(n).toLocaleString('en-US')); if (n !== value) onCommit(n); }}
        onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
      />
    </span>
  );
}

function SavToggle({ on, label, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      className={`sav-toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><span /></button>
  );
}

// ───── Panel ─────
function SavingsPanel({ fin, hide, jump }) {
  const [state, setState] = useStore();
  const undo = useUndo();
  const [rates, setRates] = React.useState(savCachedRates);
  const [rateError, setRateError] = React.useState(false);
  const [trial, setTrial] = React.useState(0);
  const [open, setOpen] = React.useState(false); // starts minimized on every visit
  const box = React.useRef(null);
  const jumped = React.useRef(jump || 0);
  React.useEffect(() => { if (jump) setOpen(true); }, [jump]);
  React.useEffect(() => {
    if (jumped.current === jump || !open || !box.current) return;
    jumped.current = jump;
    box.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [jump, open]);

  const refreshRates = React.useCallback(() => {
    savFetchRates().then(r => { if (r) setRates(r); setRateError(!r); });
  }, []);
  React.useEffect(() => {
    refreshRates();
    const onVisible = () => { if (!document.hidden) refreshRates(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  const sav = state.savings || {};
  const plans = sav.plans || [];
  const patch = fn => setState(s => ({ ...s, savings: fn(s.savings || {}) }));
  const patchItem = (key, change) => patch(v => ({ ...v, [key]: { ...(v[key] || {}), ...change } }));
  const patchPlan = (id, change) => patch(v => ({ ...v, plans: (v.plans || []).map(p => p.id === id ? { ...p, ...change } : p) }));

  if (!rates) {
    return (
      <section ref={box} className="sav card">
        <div className="fin-section-title">Savings in pounds</div>
        <p className="sav-note">{rateError ? "Couldn't load exchange rates, so there is no total to show." : 'Loading exchange rates…'}</p>
        {rateError && <button className="btn" onClick={refreshRates}>Try again</button>}
      </section>
    );
  }

  const toGBP = (n, ccy) => ccy === 'GBP' ? n : n / rates[ccy];
  const ils = gbp => savFmt(gbp * rates.ILS, 'ILS');
  const accounts = savAccounts(fin).map(a => ({
    ...a, gbp: a.amount == null || !(a.currency === 'GBP' || rates[a.currency]) ? null : toGBP(a.amount, a.currency),
  }));
  const missing = accounts.filter(a => a.gbp == null).map(a => a.label);
  const today = accounts.reduce((s, a) => s + (a.gbp || 0), 0);

  const sheetSbc = savSbcFromSheet(fin);
  const sbcAmount = sav.sbc && sav.sbc.amount != null ? sav.sbc.amount : sheetSbc && sheetSbc.amount;
  const vacIn = sav.vacation || {};
  const vac = savVacation(vacIn.days, vacIn.gross);
  const sbcPast = sheetSbc && sheetSbc.date < new Date();
  const expected = [
    {
      id: 'vacation', label: 'Vacation days payout', currency: 'ILS', amount: vac && vac.after,
      note: !vac ? 'Enter your days and monthly gross' : `${savFmt(vac.before, 'ILS')} before tax, about ${savFmt(vac.after, 'ILS')} after`,
    },
    {
      id: 'sbc', label: 'SBC, second payment', currency: 'USD', amount: sbcAmount,
      note: !sheetSbc ? 'Not found in the sheet, enter it here'
        : sbcPast ? 'Date has passed. Switch off once it is in a balance above'
        : 'After tax, expected ' + sheetSbc.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
    },
  ].map(x => ({ ...x, on: !(sav[x.id] && sav[x.id].on === false), gbp: x.amount == null ? null : toGBP(x.amount, x.currency) }));

  const incoming = expected.reduce((s, x) => s + (x.on && x.gbp ? x.gbp : 0), 0);
  const planned = plans.reduce((s, p) => s + (p.on ? p.amount || 0 : 0), 0);
  const pot = today + incoming;
  const trialMax = Math.max(0, Math.ceil((pot - planned) / 500) * 500);
  const trying = Math.min(trial, trialMax);
  const out = planned + trying;
  const left = pot - out;
  const width = n => `${pot > 0 ? Math.min(100, (n / pot) * 100) : 0}%`;

  function addPlan(amount) {
    patch(v => ({ ...v, plans: [...(v.plans || []), { id: uid(), name: '', amount, on: true }] }));
    setTrial(0);
  }
  function removePlan(plan) {
    const before = plans;
    patch(v => ({ ...v, plans: (v.plans || []).filter(p => p.id !== plan.id) }));
    undo(`Removed "${plan.name || 'Unnamed'}"`, () => patch(v => ({ ...v, plans: before })));
  }

  return (
    <section ref={box} className={`sav card ${open ? '' : 'closed'}`}>
      <button type="button" className="sav-top" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span>
          <span className="block-label">Savings today</span>
          <span className="sav-big" data-hide={hide}>{savFmt(today)}</span>
          <span className="sav-ils" data-hide={hide}>{ils(today)}</span>
        </span>
        {open && (
          <span className="sav-left">
            <span className="block-label">{incoming > 0 ? 'With expected money, after plans' : 'After plans'}</span>
            <span className={`sav-mid ${left < 0 ? 'neg' : ''}`} data-hide={hide}>{savFmt(left)}</span>
            <span className="sav-ils" data-hide={hide}>{ils(left)}</span>
          </span>
        )}
        <span className="sav-chev" aria-hidden="true">{open ? '▲' : '▼'}</span>
      </button>

      {missing.length > 0 && <div className="fin-problems">Not in the total, couldn't find in the sheet: {missing.join(', ')}</div>}

      {open && <>
      <div className="sav-bar" role="img" aria-label="Savings by account, expected money and planned spending">
        {accounts.map(a => a.gbp > 0 && <i key={a.id} style={{ width: width(a.gbp), background: a.color }} />)}
        {expected.map(x => x.on && x.gbp > 0 && <i key={x.id} className="exp" style={{ width: width(x.gbp) }} />)}
        {out > 0 && <b style={{ width: width(out) }} />}
      </div>
      <div className="sav-key">
        <span><i className="exp" />Expected</span>
        <span><i className="out" />Taken out</span>
      </div>

      <div className="sav-rows">
        {accounts.map(a => (
          <div key={a.id} className="sav-row">
            <span className="sav-dot" style={{ background: a.color }} />
            <div className="sav-name">{a.label}</div>
            <div className="sav-native" data-hide={hide}>{a.amount != null && a.currency === 'USD' ? savFmt(a.amount, a.currency) : ''}</div>
            <div className="sav-gbp" data-hide={hide}>{a.gbp == null ? 'Missing' : <>{savFmt(a.gbp)}<small>{ils(a.gbp)}</small></>}</div>
          </div>
        ))}
      </div>

      <h3 className="sav-h">Expected</h3>
      <div className="sav-rows">
        {expected.map(x => (
          <div key={x.id} className={`sav-row edit ${x.id} ${x.on ? '' : 'off'}`}>
            <SavToggle on={x.on} label={`Count ${x.label}`} onChange={on => patchItem(x.id, { on })} />
            <div className="sav-name">{x.label}<small>{x.note}</small></div>
            {x.id === 'vacation' ? (
              <div className="sav-two" data-hide={hide}>
                <label>Days<SavAmount value={vacIn.days == null ? null : vacIn.days} placeholder="0" label="Vacation days" onCommit={days => patchItem('vacation', { days })} /></label>
                <label>Monthly gross<SavAmount value={vacIn.gross == null ? null : vacIn.gross} currency="ILS" label="Monthly gross" onCommit={gross => patchItem('vacation', { gross })} /></label>
              </div>
            ) : (
              <div data-hide={hide}>
                <SavAmount value={x.amount} currency={x.currency} placeholder="Amount" label={x.label} onCommit={amount => patchItem(x.id, { amount })} />
              </div>
            )}
            <div className="sav-gbp" data-hide={hide}>{x.gbp == null ? '' : <>+{savFmt(x.gbp)}<small>{ils(x.gbp)}</small></>}</div>
          </div>
        ))}
      </div>

      <h3 className="sav-h">What if we take out{trying > 0 && <small data-hide={hide}> {savFmt(trying)} = {ils(trying)}</small>}</h3>
      <div className="sav-try">
        <input type="range" min="0" max={trialMax} step="500" value={trying} aria-label="Amount to try taking out"
          onChange={e => setTrial(Number(e.target.value))} />
        <SavAmount value={trying} currency="GBP" label="Amount to try" onCommit={n => setTrial(n || 0)} />
        <button className="btn" disabled={!trying} onClick={() => addPlan(trying)}>Keep it</button>
      </div>
      <div className="sav-rows">
        {plans.map(p => (
          <div key={p.id} className={`sav-row edit plan ${p.on ? '' : 'off'}`}>
            <SavToggle on={p.on} label={`Count ${p.name || 'this plan'}`} onChange={on => patchPlan(p.id, { on })} />
            <input className="sav-name-in" placeholder="What is it for?" aria-label="Plan name" defaultValue={p.name}
              key={p.id + p.name} onBlur={e => { if (e.target.value !== p.name) patchPlan(p.id, { name: e.target.value.trim() }); }}
              onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }} />
            <SavAmount value={p.amount} currency="GBP" label="Plan amount" onCommit={n => patchPlan(p.id, { amount: n || 0 })} />
            <button type="button" className="sav-del" aria-label={`Remove ${p.name || 'plan'}`} onClick={() => removePlan(p)}>×</button>
          </div>
        ))}
      </div>

      <div className="sav-note">
        £1 = ${rates.USD.toFixed(4)} = ₪{rates.ILS.toFixed(4)} · rate of {rates.date}
        {rateError && ' · couldn\'t refresh, using the last saved rate'}
        <br />Balances are as last entered in the sheet · synced {fin.updated}
      </div>
      </>}
    </section>
  );
}

Object.assign(window, { SavingsPanel });
