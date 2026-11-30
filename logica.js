/* Metrado de Campo — cálculos sin pantalla (se usan en la app y en las pruebas). */
(function (raiz) {
  'use strict';
  const L = {};

  L.normalizar = function (s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  };

  /** Quita el «ruido» de los decimales de la computadora (0.1 + 0.2 = 0.30000000000000004). */
  L.redondear = function (x, dec) {
    const f = Math.pow(10, dec == null ? 6 : dec);
    return Math.round((Number(x) || 0) * f) / f;
  };

  /** Lee lo que se escribe en el celular: «12,5», «12.5», «1,234.50». null = vacío, NaN = no es número. */
  L.leerNumero = function (t) {
    if (t === null || t === undefined) return null;
    if (typeof t === 'number') return isFinite(t) ? t : NaN;
    let s = String(t).replace(/\s/g, '');
    if (!s) return null;
    if (s.indexOf(',') >= 0 && s.indexOf('.') >= 0) s = s.replace(/,/g, '');
    else s = s.replace(',', '.');
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return parseFloat(s);
  };

  L.fmt = function (n, dec) {
    dec = dec == null ? 2 : dec;
    return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  };

  /** Metrado con 2 decimales, o hasta 4 si los tiene. */
  L.fmtCant = function (n) {
    const r = L.redondear(n, 4);
    let dec = 2;
    while (dec < 4 && Math.abs(r * Math.pow(10, dec) - Math.round(r * Math.pow(10, dec))) > 1e-6) dec++;
    return L.fmt(r, dec);
  };

  // ── fechas (siempre la fecha LOCAL del celular, no la de Greenwich) ──
  L.hoyISO = function (d) {
    d = d || new Date();
    const z = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
  };
  L.sumarDias = function (iso, n) {
    const p = iso.split('-').map(Number);
    return L.hoyISO(new Date(p[0], p[1] - 1, p[2] + n));
  };
  L.fechaCorta = function (iso) {
    return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
  };
  L.diaSemana = function (iso) {
    const p = iso.split('-').map(Number);
    return ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][new Date(p[0], p[1] - 1, p[2]).getDay()];
  };

  L.idNuevo = function (prefijo) {
    return (prefijo ? prefijo + '-' : '') + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  };

  L.hashTexto = function (s) {
    let h = 5381;
    s = String(s || '');
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  };

  // ── medidas (largo × ancho × alto × veces) ──
  const FACTORES = ['n', 'l', 'a', 'h'];

  /** Parcial de una línea: producto de las medidas escritas. null = línea vacía, NaN = valor no válido. */
  L.parcialLinea = function (ln) {
    const vals = FACTORES.map(function (k) { return L.leerNumero(ln[k]); });
    if (vals.some(function (v) { return typeof v === 'number' && isNaN(v); })) return NaN;
    const usados = vals.filter(function (v) { return v !== null; });
    if (!usados.length) return null;
    return L.redondear(usados.reduce(function (a, b) { return a * b; }, 1), 6);
  };

  L.totalMedidas = function (lineas) {
    let total = 0;
    const validas = [];
    for (let i = 0; i < lineas.length; i++) {
      const ln = lineas[i];
      const p = L.parcialLinea(ln);
      if (p === null) {
        if (String(ln.d || '').trim()) return { error: 'Línea ' + (i + 1) + ': escriba al menos una medida.' };
        continue;
      }
      if (isNaN(p)) return { error: 'Línea ' + (i + 1) + ': hay un valor que no es número.' };
      total += p;
      validas.push({ d: String(ln.d || '').trim(), n: ln.n || '', l: ln.l || '', a: ln.a || '', h: ln.h || '', p: p });
    }
    if (!validas.length) return { error: 'Escriba las medidas.' };
    return { total: L.redondear(total, 6), lineas: validas };
  };

  L.textoMedidas = function (lineas) {
    return lineas.map(function (ln) {
      const f = FACTORES.map(function (k) { return String(ln[k] || '').trim().replace(',', '.'); }).filter(Boolean);
      return (ln.d ? ln.d + ': ' : '') + f.join(' × ') + ' = ' + L.fmtCant(ln.p);
    }).join(' | ');
  };

  // ── partidas ──
  L.buscarPartidas = function (lista, consulta, recientes, max) {
    max = max || 80;
    lista = lista || [];
    const q = L.normalizar(consulta);
    if (!q) {
      const rec = (recientes || []).map(function (c) { return lista.find(function (p) { return p.c === c; }); })
        .filter(Boolean);
      return rec.concat(lista.filter(function (p) { return rec.indexOf(p) < 0; })).slice(0, max);
    }
    const tokens = q.split(' ');
    const res = [];
    // Si escribe un código («02.01»), se buscan las partidas que EMPIEZAN con ese código
    if (/^[\d.]+$/.test(q)) {
      lista.forEach(function (p, i) {
        const cod = L.normalizar(p.c);
        if (cod.indexOf(q) === 0) res.push([cod === q ? 0 : 1, i, p]);
      });
      res.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
      return res.slice(0, max).map(function (x) { return x[2]; });
    }
    lista.forEach(function (p, i) {
      const cod = L.normalizar(p.c), desc = L.normalizar(p.d);
      const txt = cod + ' ' + desc + ' ' + L.normalizar(p.g);
      if (!tokens.every(function (t) { return txt.indexOf(t) >= 0; })) return;
      let s = 3;
      if (cod === q) s = 0;
      else if (cod.indexOf(q) === 0) s = 1;
      else if (desc.indexOf(q) === 0) s = 2;
      res.push([s, i, p]);
    });
    res.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    return res.slice(0, max).map(function (x) { return x[2]; });
  };

  /**
   * Avance por partida = valorizado hasta el corte + metrado de campo con fecha POSTERIOR al corte.
   * servidor: [[id, fecha, item, cantidad, estado, modificado], ...] (lo que ya está en el Sheet)
   * locales: registros de este celular (mandan sobre los del Sheet con el mismo id).
   */
  L.avance = function (lista, corte, servidor, locales) {
    const fc = (corte && corte.fecha) || '';
    const todos = {};
    (servidor || []).forEach(function (r) {
      todos[r[0]] = { id: r[0], fecha: r[1], item: r[2], cantidad: Number(r[3]) || 0, estado: r[4] || 'ACTIVO', local: false };
    });
    (locales || []).forEach(function (r) {
      todos[r.id] = { id: r.id, fecha: r.fecha, item: r.item, cantidad: Number(r.cantidad) || 0,
                      estado: r.estado || 'ACTIVO', local: true };
    });
    const campo = {};
    Object.keys(todos).forEach(function (id) {
      const r = todos[id];
      if (r.estado === 'ANULADO' || (fc && r.fecha <= fc)) return;
      campo[r.item] = (campo[r.item] || 0) + r.cantidad;
    });
    const items = {};
    let base = 0, hecho = 0;
    (lista || []).forEach(function (p) {
      const t = Number(p.t) || 0, pu = Number(p.pu) || 0;
      const c = L.redondear(campo[p.c] || 0, 6);
      const acum = L.redondear((Number(p.v) || 0) + c, 6);
      items[p.c] = {
        campo: c, acum: acum, pct: t > 0 ? acum / t * 100 : 0,
        saldo: Math.max(0, L.redondear(t - acum, 6)), exceso: t > 0 && acum > t + 1e-6,
      };
      base += t * pu;
      hecho += Math.min(acum, t) * pu;
    });
    return { items: items, global: base > 0 ? hecho / base * 100 : 0, todos: todos };
  };

  // ── enlace de vinculación (lo genera el programa) ──
  L.codificarVinculo = function (obj) {
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(obj))));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  L.decodificarVinculo = function (texto) {
    let s = String(texto || '').trim();
    const i = s.indexOf('vincular=');
    if (i >= 0) s = s.slice(i + 9);
    s = s.split(/[&\s#]/)[0];
    if (!s) throw new Error('Pegue el enlace o el código que generó el programa.');
    let b = s.replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    let obj;
    try {
      obj = JSON.parse(decodeURIComponent(escape(atob(b))));
    } catch (e) {
      throw new Error('El enlace no es válido o está incompleto. Cópielo otra vez desde el programa.');
    }
    if (!obj || !/^https:\/\/script\.google(usercontent)?\.com\//.test(obj.u || '') || !obj.k || !obj.b) {
      throw new Error('El enlace no corresponde a una obra del programa. Cópielo otra vez desde el programa.');
    }
    return obj;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = L;
  else raiz.Logica = L;
})(typeof window !== 'undefined' ? window : this);
