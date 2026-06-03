import React, { useState, useEffect, useCallback, useRef } from "react";

// ============ Utilità ============
const todayKey = (d = new Date()) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const fmtDateLabel = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const t = todayKey();
  const yest = todayKey(new Date(Date.now() - 86400000));
  if (key === t) return "Oggi";
  if (key === yest) return "Ieri";
  return date.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
};

const round = (n, dec = 1) => {
  const f = Math.pow(10, dec);
  return Math.round((n + Number.EPSILON) * f) / f;
};

const MEALS = [
  { id: "colazione", label: "Colazione", time: "06:00 - 10:30" },
  { id: "pranzo", label: "Pranzo", time: "12:00 - 14:30" },
  { id: "spuntino", label: "Spuntino", time: "15:00 - 18:00" },
  { id: "cena", label: "Cena", time: "19:00 - 22:00" },
];

// ============ Storage ============
const loadDay = async (key) => {
  try {
    const r = await window.storage.get(`day:${key}`);
    return r ? JSON.parse(r.value) : { items: [] };
  } catch {
    return { items: [] };
  }
};
const saveDay = async (key, data) => {
  try {
    await window.storage.set(`day:${key}`, JSON.stringify(data));
  } catch (e) {
    console.error("save day", e);
  }
};
const loadSettings = async () => {
  try {
    const r = await window.storage.get("settings");
    return r ? JSON.parse(r.value) : { kcalLimit: 2000, proteinTarget: 0, fatTarget: 0, carbTarget: 0 };
  } catch {
    return { kcalLimit: 2000, proteinTarget: 0, fatTarget: 0, carbTarget: 0 };
  }
};
const saveSettings = async (s) => {
  try { await window.storage.set("settings", JSON.stringify(s)); } catch (e) { console.error(e); }
};

// ============ Open Food Facts ============
async function searchOFF(term) {
  const fields = "code,product_name,product_name_it,brands,nutriments,image_small_url";

  const parseProducts = (products) =>
    (products || []).map((p) => {
      const n = p.nutriments || {};
      const kcal = n["energy-kcal_100g"] ?? (n["energy_100g"] ? n["energy_100g"] / 4.184 : null);
      if (kcal == null) return null;
      return {
        code: p.code,
        name: p.product_name_it || p.product_name || "Senza nome",
        brand: p.brands || "",
        image: p.image_small_url || "",
        per100: {
          kcal: round(kcal, 1),
          protein: n.proteins_100g != null ? round(n.proteins_100g, 1) : 0,
          fat: n.fat_100g != null ? round(n.fat_100g, 1) : 0,
          carb: n.carbohydrates_100g != null ? round(n.carbohydrates_100g, 1) : 0,
          salt: n.salt_100g != null ? round(n.salt_100g, 2) : null,
        },
      };
    }).filter(Boolean);

  // Cerca prima prodotti italiani con rilevanza
  const itUrl =
    `https://world.openfoodfacts.org/api/v2/search?search_terms=${encodeURIComponent(term)}` +
    `&countries_tags=en:italy&page_size=20&fields=${fields}`;

  const itRes = await fetch(itUrl);
  if (!itRes.ok) throw new Error("OFF error");
  const itData = await itRes.json();
  const itProducts = parseProducts(itData.products);

  if (itProducts.length >= 5) return itProducts;

  // Fallback globale senza filtro paese
  const worldUrl =
    `https://world.openfoodfacts.org/api/v2/search?search_terms=${encodeURIComponent(term)}` +
    `&page_size=20&fields=${fields}`;

  const worldRes = await fetch(worldUrl);
  if (!worldRes.ok) return itProducts;
  const worldData = await worldRes.json();
  const worldProducts = parseProducts(worldData.products);

  const seen = new Set(itProducts.map((p) => p.code));
  return [...itProducts, ...worldProducts.filter((p) => !seen.has(p.code))].slice(0, 25);
}
// ============ Componenti ============
function Ring({ value, max, size = 130, stroke = 11 }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = max > 0 ? Math.min(value / max, 1) : 0;
  const over = max > 0 && value > max;
  const color = over ? "var(--danger)" : "var(--accent)";
  return (
    <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--ring-bg)" strokeWidth={stroke} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke}
        strokeDasharray={c} strokeDashoffset={c * (1 - pct)} strokeLinecap="round"
        style={{ transition: "stroke-dashoffset .6s cubic-bezier(.4,0,.2,1), stroke .3s" }}
      />
    </svg>
  );
}

function MacroBar({ label, value, target, unit, color }) {
  const pct = target > 0 ? Math.min((value / target) * 100, 100) : 0;
  return (
    <div className="macro">
      <div className="macro-head">
        <span className="macro-label">{label}</span>
        <span className="macro-val">
          {round(value)}{unit}{target > 0 && <span className="macro-target"> / {target}{unit}</span>}
        </span>
      </div>
      <div className="macro-track">
        <div className="macro-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

export default function App() {
  const [settings, setSettings] = useState(null);
  const [dateKey, setDateKey] = useState(todayKey());
  const [day, setDay] = useState({ items: [] });
  const [loading, setLoading] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [search, setShsearch] = useState({ open: false, meal: "colazione" });

  // carica settings
  useEffect(() => { (async () => { setSettings(await loadSettings()); })(); }, []);
  // carica giorno
  useEffect(() => {
    let alive = true;
    setLoading(true);
    (async () => {
      const d = await loadDay(dateKey);
      if (alive) { setDay(d); setLoading(false); }
    })();
    return () => { alive = false; };
  }, [dateKey]);

  const persist = useCallback(async (newDay) => {
    setDay(newDay);
    await saveDay(dateKey, newDay);
  }, [dateKey]);

  const addItem = async (item) => {
    const newDay = { ...day, items: [...day.items, { ...item, id: crypto.randomUUID() }] };
    await persist(newDay);
  };
  const updateItem = async (id, patch) => {
    const newDay = { ...day, items: day.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) };
    await persist(newDay);
  };
  const removeItem = async (id) => {
    await persist({ ...day, items: day.items.filter((it) => it.id !== id) });
  };

  // totali
  const computed = day.items.map((it) => {
    const f = it.grams / 100;
    return {
      ...it,
      tk: it.per100.kcal * f,
      tp: it.per100.protein * f,
      tf: it.per100.fat * f,
      tc: it.per100.carb * f,
      ts: it.per100.salt != null ? it.per100.salt * f : null,
    };
  });
  const totals = computed.reduce(
    (a, it) => ({
      kcal: a.kcal + it.tk, protein: a.protein + it.tp, fat: a.fat + it.tf,
      carb: a.carb + it.tc, salt: a.salt + (it.ts || 0),
    }),
    { kcal: 0, protein: 0, fat: 0, carb: 0, salt: 0 }
  );

  const shiftDate = (delta) => {
    const [y, m, d] = dateKey.split("-").map(Number);
    const nd = new Date(y, m - 1, d + delta);
    setDateKey(todayKey(nd));
  };

  if (!settings) return <div style={{ padding: 40, fontFamily: "sans-serif" }}>Caricamento…</div>;

  const remaining = settings.kcalLimit - totals.kcal;
  const over = remaining < 0;

  return (
    <div className="app">
      <style>{CSS}</style>

      <header className="topbar">
        <div className="brand">
          <span className="logo">◷</span>
          <span>Bilancio<strong>Calorie</strong></span>
        </div>
        <button className="icon-btn" onClick={() => setShowSettings(true)} aria-label="Impostazioni">⚙</button>
      </header>

      <div className="date-nav">
        <button className="nav-arrow" onClick={() => shiftDate(-1)}>‹</button>
        <div className="date-center">
          <span className="date-label">{fmtDateLabel(dateKey)}</span>
          <input type="date" className="date-input" value={dateKey} max={todayKey()}
            onChange={(e) => e.target.value && setDateKey(e.target.value)} />
        </div>
        <button className="nav-arrow" onClick={() => shiftDate(1)} disabled={dateKey >= todayKey()}>›</button>
      </div>

      {/* Riepilogo */}
      <section className="summary">
        <div className="ring-wrap">
          <Ring value={totals.kcal} max={settings.kcalLimit} />
          <div className="ring-center">
            <span className="ring-num">{round(Math.abs(remaining), 0)}</span>
            <span className="ring-sub">{over ? "in eccesso" : "rimanenti"}</span>
          </div>
        </div>
        <div className="summary-side">
          <div className="kcal-line">
            <span>{round(totals.kcal, 0)}</span>
            <span className="muted"> / {settings.kcalLimit} kcal</span>
          </div>
          <MacroBar label="Proteine" value={totals.protein} target={settings.proteinTarget} unit="g" color="var(--prot)" />
          <MacroBar label="Grassi" value={totals.fat} target={settings.fatTarget} unit="g" color="var(--fat)" />
          <MacroBar label="Carboidrati" value={totals.carb} target={settings.carbTarget} unit="g" color="var(--carb)" />
          {totals.salt > 0 && (
            <div className="salt-line">Sale: <strong>{round(totals.salt, 2)} g</strong></div>
          )}
        </div>
      </section>

      {/* Pasti */}
      {loading ? (
        <div className="loading">Caricamento del diario…</div>
      ) : (
        <div className="meals">
          {MEALS.map((meal) => {
            const items = computed.filter((it) => it.meal === meal.id);
            const mk = items.reduce((s, it) => s + it.tk, 0);
            return (
              <section key={meal.id} className="meal">
                <div className="meal-head">
                  <div>
                    <h3>{meal.label}</h3>
                    <span className="meal-time">{meal.time}</span>
                  </div>
                  <div className="meal-right">
                    <span className="meal-kcal">{round(mk, 0)} kcal</span>
                    <button className="add-btn" onClick={() => setShsearch({ open: true, meal: meal.id })}>+</button>
                  </div>
                </div>
                {items.length === 0 ? (
                  <p className="empty">Nessun alimento</p>
                ) : (
                  <ul className="food-list">
                    {items.map((it) => (
                      <FoodRow key={it.id} item={it} onUpdate={updateItem} onRemove={removeItem} />
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      {search.open && (
        <SearchModal
          meal={search.meal}
          onClose={() => setShsearch({ ...search, open: false })}
          onAdd={(item) => { addItem({ ...item, meal: search.meal }); }}
        />
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSave={async (s) => { setSettings(s); await saveSettings(s); setShowSettings(false); }}
        />
      )}
    </div>
  );
}

function FoodRow({ item, onUpdate, onRemove }) {
  const [editing, setEditing] = useState(false);
  const [grams, setGrams] = useState(String(item.grams));

  const commit = () => {
    const g = parseFloat(grams.replace(",", "."));
    if (!isNaN(g) && g > 0) onUpdate(item.id, { grams: g });
    else setGrams(String(item.grams));
    setEditing(false);
  };

  return (
    <li className="food-row">
      <div className="food-main">
        <span className="food-name">{item.name}</span>
        {item.brand && <span className="food-brand">{item.brand}</span>}
        <div className="food-macros">
          <span className="chip prot">P {round(item.tp)}</span>
          <span className="chip fat">G {round(item.tf)}</span>
          <span className="chip carb">C {round(item.tc)}</span>
          {item.ts != null && <span className="chip salt">Sale {round(item.ts, 2)}</span>}
        </div>
      </div>
      <div className="food-end">
        {editing ? (
          <input
            className="grams-input" autoFocus inputMode="decimal" value={grams}
            onChange={(e) => setGrams(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && commit()}
          />
        ) : (
          <button className="grams-display" onClick={() => setEditing(true)}>{round(item.grams)} g</button>
        )}
        <span className="food-kcal">{round(item.tk, 0)} kcal</span>
        <button className="del-btn" onClick={() => onRemove(item.id)} aria-label="Elimina">×</button>
      </div>
    </li>
  );
}

function SearchModal({ meal, onClose, onAdd }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const [state, setState] = useState("idle"); // idle | loading | done | error
  const [selected, setSelected] = useState(null);
  const [manual, setManual] = useState(false);
  const debounce = useRef(null);

  const run = (term) => {
    if (!term.trim()) { setResults([]); setState("idle"); return; }
    setState("loading");
    searchOFF(term)
      .then((r) => { setResults(r); setState("done"); })
      .catch(() => setState("error"));
  };

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => run(q), 450);
    return () => clearTimeout(debounce.current);
  }, [q]);

  const mealLabel = MEALS.find((m) => m.id === meal)?.label || "";

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Aggiungi a {mealLabel}</h2>
          <button className="icon-btn" onClick={onClose}>×</button>
        </div>

        {selected ? (
          <PortionEditor food={selected} onBack={() => setSelected(null)}
            onConfirm={(grams) => { onAdd({ name: selected.name, brand: selected.brand, per100: selected.per100, grams }); onClose(); }} />
        ) : manual ? (
          <ManualForm onBack={() => setManual(false)}
            onConfirm={(food, grams) => { onAdd({ ...food, grams }); onClose(); }} />
        ) : (
          <>
            <input className="search-field" autoFocus placeholder="Cerca un alimento…"
              value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="results">
              {state === "loading" && <p className="hint">Ricerca in corso…</p>}
              {state === "error" && <p className="hint err">Errore di rete. Riprova o aggiungi manualmente.</p>}
              {state === "done" && results.length === 0 && <p className="hint">Nessun risultato trovato.</p>}
              {results.map((r) => (
                <button key={r.code} className="result-row" onClick={() => setSelected(r)}>
                  {r.image && <img src={r.image} alt="" className="result-img" onError={(e) => (e.target.style.display = "none")} />}
                  <div className="result-info">
                    <span className="result-name">{r.name}</span>
                    {r.brand && <span className="result-brand">{r.brand}</span>}
                  </div>
                  <span className="result-kcal">{round(r.per100.kcal, 0)} kcal<small>/100g</small></span>
                </button>
              ))}
            </div>
            <button className="manual-link" onClick={() => setManual(true)}>+ Aggiungi alimento manualmente</button>
          </>
        )}
      </div>
    </div>
  );
}

function PortionEditor({ food, onBack, onConfirm }) {
  const [grams, setGrams] = useState("100");
  const g = parseFloat(grams.replace(",", ".")) || 0;
  const f = g / 100;
  return (
    <div className="portion">
      <button className="back-link" onClick={onBack}>‹ Indietro</button>
      <h3 className="portion-name">{food.name}</h3>
      {food.brand && <p className="portion-brand">{food.brand}</p>}
      <label className="portion-label">Porzione (grammi)</label>
      <input className="portion-input" autoFocus inputMode="decimal" value={grams}
        onChange={(e) => setGrams(e.target.value)} />
      <div className="portion-stats">
        <Stat label="Calorie" value={round(food.per100.kcal * f, 0)} unit="kcal" />
        <Stat label="Proteine" value={round(food.per100.protein * f)} unit="g" />
        <Stat label="Grassi" value={round(food.per100.fat * f)} unit="g" />
        <Stat label="Carboidrati" value={round(food.per100.carb * f)} unit="g" />
        {food.per100.salt != null && <Stat label="Sale" value={round(food.per100.salt * f, 2)} unit="g" />}
      </div>
      <button className="confirm-btn" disabled={g <= 0} onClick={() => onConfirm(g)}>Aggiungi</button>
    </div>
  );
}

function ManualForm({ onBack, onConfirm }) {
  const [v, setV] = useState({ name: "", kcal: "", protein: "", fat: "", carb: "", salt: "", grams: "100" });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const num = (x) => parseFloat(String(x).replace(",", ".")) || 0;
  const valid = v.name.trim() && num(v.kcal) >= 0 && num(v.grams) > 0;
  return (
    <div className="portion">
      <button className="back-link" onClick={onBack}>‹ Indietro</button>
      <h3 className="portion-name">Alimento manuale</h3>
      <p className="portion-brand">Valori per 100 g</p>
      <input className="portion-input mb" placeholder="Nome alimento" value={v.name} onChange={set("name")} />
      <div className="grid2">
        <Field label="Calorie (kcal)" value={v.kcal} onChange={set("kcal")} />
        <Field label="Proteine (g)" value={v.protein} onChange={set("protein")} />
        <Field label="Grassi (g)" value={v.fat} onChange={set("fat")} />
        <Field label="Carboidrati (g)" value={v.carb} onChange={set("carb")} />
        <Field label="Sale (g, opz.)" value={v.salt} onChange={set("salt")} />
        <Field label="Porzione (g)" value={v.grams} onChange={set("grams")} />
      </div>
      <button className="confirm-btn" disabled={!valid}
        onClick={() => onConfirm({
          name: v.name.trim(), brand: "",
          per100: {
            kcal: num(v.kcal), protein: num(v.protein), fat: num(v.fat),
            carb: num(v.carb), salt: v.salt.trim() ? num(v.salt) : null,
          },
        }, num(v.grams))}>
        Aggiungi
      </button>
    </div>
  );
}

function Field({ label, value, onChange }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input inputMode="decimal" value={value} onChange={onChange} />
    </label>
  );
}

function Stat({ label, value, unit }) {
  return (
    <div className="stat">
      <span className="stat-val">{value}<small>{unit}</small></span>
      <span className="stat-label">{label}</span>
    </div>
  );
}

function SettingsModal({ settings, onClose, onSave }) {
  const [v, setV] = useState({
    kcalLimit: String(settings.kcalLimit),
    proteinTarget: String(settings.proteinTarget || ""),
    fatTarget: String(settings.fatTarget || ""),
    carbTarget: String(settings.carbTarget || ""),
  });
  const num = (x) => parseFloat(String(x).replace(",", ".")) || 0;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Impostazioni</h2>
          <button className="icon-btn" onClick={onClose}>×</button>
        </div>
        <div className="portion">
          <Field label="Limite calorico giornaliero (kcal)" value={v.kcalLimit} onChange={(e) => setV({ ...v, kcalLimit: e.target.value })} />
          <p className="portion-brand mt">Obiettivi macro (opzionali)</p>
          <div className="grid2">
            <Field label="Proteine (g)" value={v.proteinTarget} onChange={(e) => setV({ ...v, proteinTarget: e.target.value })} />
            <Field label="Grassi (g)" value={v.fatTarget} onChange={(e) => setV({ ...v, fatTarget: e.target.value })} />
            <Field label="Carboidrati (g)" value={v.carbTarget} onChange={(e) => setV({ ...v, carbTarget: e.target.value })} />
          </div>
          <button className="confirm-btn" onClick={() => onSave({
            kcalLimit: num(v.kcalLimit) || 2000,
            proteinTarget: num(v.proteinTarget),
            fatTarget: num(v.fatTarget),
            carbTarget: num(v.carbTarget),
          })}>Salva</button>
        </div>
      </div>
    </div>
  );
}

const CSS = `
:root{
  --bg:#0f1115; --surface:#181b22; --surface2:#20242e; --border:#2a2f3a;
  --text:#eef1f6; --muted:#8b93a3; --accent:#5fd28a; --danger:#ff6b6b;
  --ring-bg:#262b36; --prot:#6aa9ff; --fat:#ffb547; --carb:#c389ff; --salt:#9aa3b2;
}
*{box-sizing:border-box;margin:0;padding:0;}
.app{
  font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;
  background:radial-gradient(1200px 600px at 50% -10%,#1a2030 0%,var(--bg) 55%);
  color:var(--text);min-height:100vh;max-width:560px;margin:0 auto;padding-bottom:60px;
  -webkit-font-smoothing:antialiased;
}
.topbar{display:flex;align-items:center;justify-content:space-between;padding:18px 20px;}
.brand{display:flex;align-items:center;gap:10px;font-size:19px;letter-spacing:.3px;}
.brand strong{color:var(--accent);font-weight:700;}
.logo{font-size:22px;color:var(--accent);}
.icon-btn{background:none;border:none;color:var(--muted);font-size:22px;cursor:pointer;line-height:1;padding:4px 8px;border-radius:8px;transition:.15s;}
.icon-btn:hover{color:var(--text);background:var(--surface2);}
.date-nav{display:flex;align-items:center;justify-content:space-between;padding:0 20px 16px;}
.nav-arrow{background:var(--surface);border:1px solid var(--border);color:var(--text);width:38px;height:38px;border-radius:12px;font-size:22px;cursor:pointer;transition:.15s;}
.nav-arrow:hover:not(:disabled){background:var(--surface2);}
.nav-arrow:disabled{opacity:.3;cursor:default;}
.date-center{text-align:center;position:relative;}
.date-label{display:block;font-size:17px;font-weight:600;text-transform:capitalize;}
.date-input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;}
.summary{background:var(--surface);border:1px solid var(--border);border-radius:22px;margin:0 16px 18px;padding:22px;display:flex;gap:22px;align-items:center;}
.ring-wrap{position:relative;flex-shrink:0;}
.ring-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;}
.ring-num{font-size:30px;font-weight:700;line-height:1;}
.ring-sub{font-size:11px;color:var(--muted);margin-top:3px;text-transform:uppercase;letter-spacing:.5px;}
.summary-side{flex:1;min-width:0;}
.kcal-line{font-size:22px;font-weight:700;margin-bottom:14px;}
.kcal-line .muted{font-size:14px;font-weight:400;color:var(--muted);}
.macro{margin-bottom:11px;}
.macro-head{display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:5px;}
.macro-label{color:var(--muted);}
.macro-val{font-weight:600;}
.macro-target{color:var(--muted);font-weight:400;}
.macro-track{height:6px;background:var(--ring-bg);border-radius:6px;overflow:hidden;}
.macro-fill{height:100%;border-radius:6px;transition:width .5s cubic-bezier(.4,0,.2,1);}
.salt-line{font-size:12.5px;color:var(--muted);margin-top:8px;}
.salt-line strong{color:var(--text);}
.meals{padding:0 16px;}
.meal{background:var(--surface);border:1px solid var(--border);border-radius:18px;margin-bottom:14px;padding:16px 18px;}
.meal-head{display:flex;justify-content:space-between;align-items:flex-start;}
.meal-head h3{font-size:16px;font-weight:600;}
.meal-time{font-size:11px;color:var(--muted);}
.meal-right{display:flex;align-items:center;gap:12px;}
.meal-kcal{font-size:13px;color:var(--accent);font-weight:600;}
.add-btn{background:var(--accent);color:#0c1410;border:none;width:30px;height:30px;border-radius:10px;font-size:21px;line-height:1;cursor:pointer;font-weight:600;transition:.15s;}
.add-btn:hover{filter:brightness(1.1);}
.empty{color:var(--muted);font-size:13px;margin-top:10px;font-style:italic;}
.food-list{list-style:none;margin-top:12px;display:flex;flex-direction:column;gap:10px;}
.food-row{display:flex;justify-content:space-between;gap:10px;padding-top:10px;border-top:1px solid var(--border);}
.food-row:first-child{border-top:none;padding-top:0;}
.food-main{min-width:0;flex:1;}
.food-name{display:block;font-size:14.5px;font-weight:500;}
.food-brand{display:block;font-size:11px;color:var(--muted);margin-top:1px;}
.food-macros{display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;}
.chip{font-size:10.5px;padding:2px 7px;border-radius:20px;background:var(--surface2);}
.chip.prot{color:var(--prot);} .chip.fat{color:var(--fat);} .chip.carb{color:var(--carb);} .chip.salt{color:var(--salt);}
.food-end{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0;}
.grams-display{background:var(--surface2);border:1px solid var(--border);color:var(--text);font-size:12.5px;padding:3px 9px;border-radius:8px;cursor:pointer;}
.grams-input{width:74px;background:var(--surface2);border:1px solid var(--accent);color:var(--text);font-size:12.5px;padding:3px 8px;border-radius:8px;text-align:right;}
.food-kcal{font-size:13px;font-weight:600;}
.del-btn{background:none;border:none;color:var(--muted);font-size:18px;cursor:pointer;line-height:1;padding:0 2px;}
.del-btn:hover{color:var(--danger);}
.loading{text-align:center;color:var(--muted);padding:40px;}
.overlay{position:fixed;inset:0;background:rgba(0,0,0,.6);backdrop-filter:blur(4px);display:flex;align-items:flex-end;justify-content:center;z-index:50;}
.modal{background:var(--surface);border:1px solid var(--border);border-radius:22px 22px 0 0;width:100%;max-width:560px;max-height:88vh;overflow-y:auto;padding:20px;animation:slideUp .25s ease;}
@keyframes slideUp{from{transform:translateY(40px);opacity:0;}to{transform:translateY(0);opacity:1;}}
.modal-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;}
.modal-head h2{font-size:18px;}
.search-field{width:100%;background:var(--surface2);border:1px solid var(--border);color:var(--text);font-size:15px;padding:13px 15px;border-radius:13px;outline:none;}
.search-field:focus{border-color:var(--accent);}
.results{margin-top:12px;display:flex;flex-direction:column;gap:6px;min-height:60px;}
.hint{color:var(--muted);font-size:13px;text-align:center;padding:18px;}
.hint.err{color:var(--danger);}
.result-row{display:flex;align-items:center;gap:11px;background:var(--surface2);border:1px solid var(--border);border-radius:12px;padding:9px 12px;cursor:pointer;text-align:left;transition:.12s;}
.result-row:hover{border-color:var(--accent);}
.result-img{width:38px;height:38px;object-fit:cover;border-radius:8px;background:#000;flex-shrink:0;}
.result-info{flex:1;min-width:0;}
.result-name{display:block;font-size:14px;color:var(--text);}
.result-brand{display:block;font-size:11px;color:var(--muted);}
.result-kcal{font-size:13px;font-weight:600;color:var(--accent);white-space:nowrap;}
.result-kcal small{color:var(--muted);font-weight:400;display:block;text-align:right;}
.manual-link{margin-top:14px;width:100%;background:none;border:1px dashed var(--border);color:var(--muted);padding:11px;border-radius:12px;cursor:pointer;font-size:13.5px;transition:.15s;}
.manual-link:hover{color:var(--text);border-color:var(--muted);}
.portion{display:flex;flex-direction:column;}
.back-link{align-self:flex-start;background:none;border:none;color:var(--muted);cursor:pointer;font-size:14px;margin-bottom:10px;padding:0;}
.portion-name{font-size:17px;font-weight:600;}
.portion-brand{font-size:12.5px;color:var(--muted);margin-top:2px;}
.portion-brand.mt{margin-top:16px;}
.portion-label{font-size:12.5px;color:var(--muted);margin:16px 0 6px;}
.portion-input{background:var(--surface2);border:1px solid var(--border);color:var(--text);font-size:18px;padding:12px 14px;border-radius:12px;outline:none;font-weight:600;}
.portion-input:focus{border-color:var(--accent);}
.portion-input.mb{margin-top:14px;font-size:15px;font-weight:400;}
.portion-stats{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0;}
.stat{background:var(--surface2);border:1px solid var(--border);border-radius:12px;padding:11px 14px;flex:1;min-width:80px;text-align:center;}
.stat-val{display:block;font-size:18px;font-weight:700;}
.stat-val small{font-size:11px;color:var(--muted);font-weight:400;margin-left:2px;}
.stat-label{font-size:11px;color:var(--muted);}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px;}
.field{display:flex;flex-direction:column;gap:5px;}
.field span{font-size:12px;color:var(--muted);}
.field input{background:var(--surface2);border:1px solid var(--border);color:var(--text);font-size:15px;padding:10px 12px;border-radius:10px;outline:none;}
.field input:focus{border-color:var(--accent);}
.confirm-btn{margin-top:20px;background:var(--accent);color:#0c1410;border:none;padding:14px;border-radius:13px;font-size:15px;font-weight:700;cursor:pointer;transition:.15s;}
.confirm-btn:hover:not(:disabled){filter:brightness(1.08);}
.confirm-btn:disabled{opacity:.4;cursor:default;}
@media(min-width:560px){.overlay{align-items:center;}.modal{border-radius:22px;}}
`;
