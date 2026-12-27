// finance_scan.jsx — Turns the raw Investments tab into Finance rows.
//
// Expected shape (row order and row count are free to change):
//   A = name, B = amount in ILS, C = foreign amount ("$1,234") or status text
//   ("Dec 26", "Frozen"), later columns = quarter-end values under date headers.
// A heading is a name with B and C empty, after a blank or total row. Headings
// matching pension / stock comp switch section; anything else is investments.

const FIN_SYMBOLS = { '$': 'USD', '£': 'GBP', '€': 'EUR', '₪': 'ILS' };

function finCurrencyOf(display) {
  const sym = Object.keys(FIN_SYMBOLS).find(s => String(display).includes(s));
  return sym ? FIN_SYMBOLS[sym] : null;
}

// Rows are "Title - detail - detail"; repeated titles borrow their first detail
// so that several funds of the same kind stay distinguishable.
function finLabelParts(label) {
  return String(label)
    .replace(/\s*-?\s*opens\s*(?=[\d(A-Z])/i, ' - opens ')
    .split(/\s+-\s+|\s*\|\s*/)
    .map(p => p.trim())
    .filter(Boolean);
}

function scanInvestmentsTab(tab, usdRate) {
  const out = { investments: [], pension: [], rsu: [], problems: [] };
  const { values, display } = tab;
  const quarterCols = values[0]
    .map((h, i) => ({ i, t: Date.parse(h), label: display[0][i] }))
    .filter(c => c.i > 2 && !isNaN(c.t));

  let section = 'investments';
  let prevName = '';
  const rows = [];

  for (let r = 1; r < values.length; r++) {
    const v = values[r], d = display[r].map(x => String(x).trim());
    const name = d[0];
    const afterBreak = !prevName || /^total/i.test(prevName);
    prevName = name;
    if (!name || /^total/i.test(name)) continue;

    if (!d[1] && !d[2]) {
      if (/pension/i.test(name) && afterBreak) section = 'pension';
      else if (/stock|rsu|equity/i.test(name) && afterBreak) section = 'rsu';
      else if (afterBreak) section = 'investments';
      else out.problems.push(name);
      continue;
    }

    const cIsNumber = typeof v[2] === 'number';
    const quarters = quarterCols.filter(c => typeof v[c.i] === 'number');
    const latest = quarters[quarters.length - 1];

    if (section === 'rsu') {
      // A grant whose latest quarter is 0 has been sold or closed out
      if (latest && v[latest.i] === 0) continue;
      if (typeof v[1] !== 'number') { out.problems.push(name); continue; }
      out.rsu.push({ id: 'r' + r, name, shares: v[1], note: cIsNumber ? String(v[2]) : d[2], kind: 'private' });
      continue;
    }

    let amount = null;
    const bCur = finCurrencyOf(d[1]) || 'ILS';
    const foreign = cIsNumber ? { amount: v[2], currency: finCurrencyOf(d[2]) || 'USD' } : null;
    if (typeof v[1] === 'number') {
      if (bCur === 'ILS') amount = v[1];
      else if (bCur === 'USD') amount = v[1] * usdRate;
    } else if (!d[1] && foreign && foreign.currency === 'USD') {
      amount = foreign.amount * usdRate;
    }
    if (amount === null) { out.problems.push(name); continue; }

    // "without yield" rows keep only the money paid in under Amount; what the
    // position is worth is its most recent quarter-end value.
    let valuedNote = null;
    if (/without yield/i.test(name) && latest && v[latest.i] > 0) {
      valuedNote = `Value at ${latest.label} · ₪${Math.round(amount).toLocaleString('en-US')} deposited`;
      amount = v[latest.i];
    }
    if (!amount && !foreign) continue;

    const status = cIsNumber ? '' : d[2].replace(/\s*-\s*/g, ' · ');
    rows.push({ r, section, parts: finLabelParts(name), amount, foreign, status, valuedNote });
  }

  const titleCount = {};
  rows.forEach(x => { const k = x.section + x.parts[0]; titleCount[k] = (titleCount[k] || 0) + 1; });

  rows.forEach(x => {
    const take = titleCount[x.section + x.parts[0]] > 1 || x.section === 'pension' ? 2 : 1;
    const title = x.parts.slice(0, take).join(' · ');
    const detail = x.valuedNote || x.parts.slice(take).join(' · ');
    if (x.section === 'pension') {
      out.pension.push({ id: 'p' + x.r, name: title, note: detail, amount: x.amount, currency: 'ILS', updated: x.status || '—' });
    } else {
      out.investments.push({
        id: 'i' + x.r, name: title, amount: x.amount, currency: 'ILS',
        note: [detail, x.status].filter(Boolean).join(' · '),
        foreign: x.foreign, frozen: /frozen/i.test(x.status),
      });
    }
  });
  return out;
}

// API payload → what the Finance tab renders. Falls back to the backend's own
// lists if the tab is missing or no longer looks like the shape above.
function resolveFinance(fin, usdRate) {
  if (!fin.invTab || !fin.invTab.values || !fin.invTab.values.length) return fin;
  const scan = scanInvestmentsTab(fin.invTab, usdRate);
  if (!scan.investments.length) return { ...fin, problems: ['the Investments tab layout'] };
  return { ...fin, ...scan };
}

Object.assign(window, { scanInvestmentsTab, resolveFinance });
