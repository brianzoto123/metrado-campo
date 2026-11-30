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
  L.avance = function (lista, corte, servidor, locales, hasta) {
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
      if (r.estado === 'ANULADO' || (fc && r.fecha <= fc) || (hasta && r.fecha > hasta)) return;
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

  // ── programación: cuánto se debería llevar (cronograma) ──
  function fechaDe(iso) {
    const p = iso.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }

  /** Calendario de la obra: {lab: días que se trabaja (0 = lunes … 6 = domingo), fer: ['aaaa-mm-dd', …]}. */
  L.esLaborable = function (iso, cal) {
    if (!cal) return true;
    const dow = (fechaDe(iso).getDay() + 6) % 7;
    if (cal.lab && cal.lab.indexOf(dow) < 0) return false;
    return !(cal.fer && cal.fer.indexOf(iso) >= 0);
  };

  /** Días de trabajo entre dos fechas, ambas incluidas. */
  L.diasLab = function (ini, fin, cal) {
    if (!ini || !fin || fin < ini) return 0;
    let n = 0, d = ini, vueltas = 0;
    while (d <= fin && vueltas++ < 5000) {
      if (L.esLaborable(d, cal)) n++;
      d = L.sumarDias(d, 1);
    }
    return n;
  };

  /**
   * Plan de una partida a una fecha (al final de ese día), repartiendo su metrado en partes iguales
   * entre sus días de trabajo. p: {t: metrado, ini, fin, dl: días de trabajo}. null si no tiene cronograma.
   */
  L.planPartida = function (p, fecha, cal) {
    if (!p || !p.ini || !p.fin) return null;
    const total = Number(p.t) || 0;
    const dias = Number(p.dl) || L.diasLab(p.ini, p.fin, cal) || 1;
    let hechos;
    if (fecha < p.ini) hechos = 0;
    else if (fecha >= p.fin) hechos = dias;
    else hechos = Math.min(dias, L.diasLab(p.ini, fecha, cal));
    const activa = fecha >= p.ini && fecha <= p.fin;
    const porDia = total / dias;
    return {
      prog: L.redondear(total * hechos / dias, 6),
      meta: activa && L.esLaborable(fecha, cal) ? L.redondear(porDia, 6) : 0,
      porDia: L.redondear(porDia, 6), activa: activa, dias: dias,
      pct: total > 0 ? hechos / dias * 100 : 0,
    };
  };

  /**
   * Avance programado de toda la obra a una fecha, según la programación mensual del programa.
   * prog: [[inicio, fin, monto], …] (cada mes recortado al plazo de la obra); cd: costo directo total.
   */
  L.programadoGlobal = function (prog, cd, fecha, cal) {
    if (!prog || !prog.length || !(cd > 0)) return null;
    let acum = 0;
    prog.forEach(function (m) {
      const ini = m[0], fin = m[1], monto = Number(m[2]) || 0;
      if (!ini || !fin) return;
      if (fecha >= fin) acum += monto;
      else if (fecha >= ini) {
        const tot = L.diasLab(ini, fin, cal) || L.diasLab(ini, fin, null);
        const hechos = L.diasLab(ini, fecha, cal) || 0;
        acum += tot ? monto * Math.min(1, hechos / tot) : 0;
      }
    });
    return { monto: acum, pct: acum / cd * 100 };
  };

  /**
   * Partidas a mostrar en «Meta del día»: las que se ejecutan ese día y las que ya debían terminar y no
   * terminaron. Ordenadas: más atrasadas primero, luego las críticas.
   * hechos: {item: metrado acumulado real a esa fecha}; delDia: {item: metrado anotado ese día}.
   */
  /** Partidas globales que duran todo el plazo (agua, energía, seguridad…): no tienen meta diaria real. */
  L.esContinua = function (p, plan) {
    const u = L.normalizar(p.u).replace(/\./g, '');
    return ['glb', 'gbl', 'global', 'est', 'mes', 'meses'].indexOf(u) >= 0 && (plan ? plan.dias : 0) > 7;
  };

  L.metasDelDia = function (lista, fecha, cal, hechos, delDia) {
    const out = [];
    const ayer = L.sumarDias(fecha, -1);
    (lista || []).forEach(function (p) {
      const pl = L.planPartida(p, fecha, cal);
      if (!pl || L.esContinua(p, pl)) return;
      const real = Number(hechos[p.c]) || 0;
      const hoy = Number(delDia[p.c]) || 0;
      const total = Number(p.t) || 0;
      const tol = Math.max(1e-6, total * 0.001);
      const vencida = fecha > p.fin && total - real > tol;
      if (!pl.activa && !vencida) return;
      // Atraso con el que empezó el día: lo programado hasta ayer contra lo que se llevaba antes de hoy
      const atraso = L.redondear(L.planPartida(p, ayer, cal).prog - (real - hoy), 6);
      out.push({
        p: p, plan: pl, real: real, hoy: hoy, vencida: vencida,
        atraso: atraso, atrasoPct: total > 0 ? atraso / total * 100 : 0, critica: !!Number(p.cr),
        falta: Math.max(0, L.redondear(pl.prog - real, 6)),       // lo que falta hoy para terminar el día al día
      });
    });
    out.sort(function (a, b) {
      const aa = a.atrasoPct > 0.5 ? 1 : 0, bb = b.atrasoPct > 0.5 ? 1 : 0;
      if (aa !== bb) return bb - aa;
      if (aa && bb && a.atrasoPct !== b.atrasoPct) return b.atrasoPct - a.atrasoPct;
      if (a.critica !== b.critica) return a.critica ? -1 : 1;
      return a.p.c < b.p.c ? -1 : 1;
    });
    return out;
  };

  /** Partidas que empiezan en los próximos «dias» días (para prever material y personal). */
  L.proximas = function (lista, fecha, dias) {
    const hasta = L.sumarDias(fecha, dias);
    return (lista || []).filter(function (p) { return p.ini && p.ini > fecha && p.ini <= hasta; })
      .sort(function (a, b) { return a.ini < b.ini ? -1 : a.ini > b.ini ? 1 : (a.c < b.c ? -1 : 1); });
  };

  /**
   * Botones de llenado rápido de una tarjeta de meta: [{et, cant}] sin repetir cantidades.
   * m: elemento de L.metasDelDia.
   */
  L.opcionesRapidas = function (m) {
    const p = m.p;
    const total = Number(p.t) || 0;
    const tol = Math.max(1e-6, total * 0.001);
    const saldo = L.redondear(total - m.real, 6);
    const ops = [];
    function op(et, cant) {
      cant = L.redondear(Math.min(cant, saldo), 6);
      if (cant > tol && !ops.some(function (o) { return Math.abs(o.cant - cant) <= tol; })) ops.push({ et: et, cant: cant });
    }
    if (m.vencida) {
      op('Completar', saldo);
    } else {
      op('Meta del día', m.plan.meta);
      op('Ponerse al día', m.falta);
      if (saldo <= m.falta + tol || m.plan.meta >= saldo - tol) op('Terminar', saldo);
    }
    return ops;
  };

  function cmpCodigo(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /**
   * Resumen de un día para el cuaderno de obra.
   * todos: registros de todos los celulares ({id: {fecha, item, cantidad, estado}}); locales: registros de este
   * celular por id (para ubicación y observación); acum: {item: metrado acumulado al final de ese día}.
   */
  L.resumenDia = function (lista, fecha, todos, locales, notas, acum) {
    const porItem = {};
    Object.keys(todos || {}).forEach(function (id) {
      const r = todos[id];
      if (r.fecha !== fecha || r.estado === 'ANULADO') return;
      const x = porItem[r.item] || (porItem[r.item] = { cant: 0, n: 0, ubic: [], obs: [] });
      x.cant += Number(r.cantidad) || 0;
      x.n++;
      const loc = locales && locales[id];
      if (loc) {
        if (loc.ubicacion && x.ubic.indexOf(loc.ubicacion) < 0) x.ubic.push(loc.ubicacion);
        if (loc.obs && x.obs.indexOf(loc.obs) < 0) x.obs.push(loc.obs);
      }
    });
    const mapa = {};
    (lista || []).forEach(function (p) { mapa[p.c] = p; });
    const grupos = [], idx = {};
    Object.keys(porItem).sort(cmpCodigo).forEach(function (c) {
      const p = mapa[c] || { c: c, d: '(ítem que no está en el presupuesto)', u: '', t: 0, g: '' };
      const x = porItem[c];
      const g = p.g || '';
      if (!Object.prototype.hasOwnProperty.call(idx, g)) {
        idx[g] = grupos.length;
        grupos.push({ g: g, filas: [] });
      }
      const a = L.redondear(Number(acum && acum[c]) || 0, 6), t = Number(p.t) || 0;
      grupos[idx[g]].filas.push({ c: c, d: p.d, u: p.u, cant: L.redondear(x.cant, 6), n: x.n, acum: a, total: t,
                                  pct: t > 0 ? a / t * 100 : 0, ubic: x.ubic, obs: x.obs });
    });
    const delDia = (notas || []).filter(function (n) { return n.fecha === fecha && n.estado !== 'ANULADO'; })
      .sort(function (a, b) { return cmpCodigo(a.registrado || '', b.registrado || ''); });
    return { fecha: fecha, grupos: grupos, notas: delDia, partidas: Object.keys(porItem).length };
  };

  /** Texto del resumen del día, listo para pasarlo al cuaderno de obra. avance: {real, prog} en % o null. */
  L.textoResumen = function (res, obra, avance) {
    const l = ['RESUMEN DEL DÍA PARA EL CUADERNO DE OBRA'];
    if (obra) l.push('Obra: ' + obra);
    l.push('Fecha: ' + L.diaSemana(res.fecha) + ' ' + L.fechaCorta(res.fecha));
    l.push('');
    l.push('TRABAJOS EJECUTADOS:');
    if (!res.grupos.length) l.push('  (no se anotaron metrados este día)');
    let n = 0;
    res.grupos.forEach(function (g) {
      if (g.g) l.push('  ' + g.g.toUpperCase());
      g.filas.forEach(function (f) {
        n++;
        l.push('   ' + n + '. ' + f.c + ' ' + f.d + ': ' + L.fmtCant(f.cant) + ' ' + f.u +
          (f.total > 0 ? ' (acumulado ' + L.fmtCant(f.acum) + ' de ' + L.fmtCant(f.total) + ' ' + f.u + ', ' +
            L.fmt(f.pct, 2) + ' %)' : '') + (f.ubic.length ? ' — ' + f.ubic.join('; ') : ''));
        f.obs.forEach(function (o) { l.push('      Obs.: ' + o); });
      });
    });
    l.push('');
    l.push('OCURRENCIAS:');
    if (!res.notas.length) l.push('  (sin notas)');
    res.notas.forEach(function (nt) {
      l.push('  - [' + nt.tipo + ']' + (nt.item ? ' (Partida ' + nt.item + ')' : '') + ' ' +
        String(nt.texto || '').replace(/\s*\n\s*/g, ' '));
    });
    if (avance) {
      l.push('');
      let t = 'AVANCE FÍSICO ACUMULADO: ' + L.fmt(avance.real, 2) + ' %';
      if (avance.prog != null) {
        const d = avance.real - avance.prog;
        t += ' (programado ' + L.fmt(avance.prog, 2) + ' %; ' + (d >= -0.005 ? 'adelanto ' : 'atraso ') +
          L.fmt(Math.abs(d), 2) + ' %)';
      }
      l.push(t);
    }
    return l.join('\n');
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
