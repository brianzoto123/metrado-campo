/* Metrado de Campo — app del celular. Guarda todo en el celular y lo envía al Google Sheet cuando hay señal. */
(function () {
  'use strict';
  const L = window.Logica;
  const VERSION_APP = '1.3.0';
  const TIPOS_NOTA = ['Ocurrencia', 'Incidencia', 'Consulta / pedido', 'Material', 'Personal y equipo',
                      'Clima', 'Seguridad', 'Otro'];
  const $ = function (s) { return document.querySelector(s); };
  const esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  // ───────────────────────── almacenamiento en el celular ─────────────────────────
  const LS = {
    leer: function (k, def) {
      try {
        const v = localStorage.getItem(k);
        return v ? JSON.parse(v) : def;
      } catch (e) {
        return def;
      }
    },
    guardar: function (k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
        return true;
      } catch (e) {
        aviso('No se pudo guardar en el celular (memoria llena).', 'error');
        return false;
      }
    },
    borrar: function (k) {
      try { localStorage.removeItem(k); } catch (e) { /* nada */ }
    },
  };

  // ───────────────────────── estado ─────────────────────────
  const E = {
    obras: LS.leer('mc_obras', []),
    activa: LS.leer('mc_activa', null),
    disp: LS.leer('mc_dispositivo', null),
    vista: 'hoy', fecha: L.hoyISO(), pila: 0, saltando: false, destino: null,
    partidas: null, mapa: {}, registros: {}, notas: {}, servidor: [], recientes: [], ubicaciones: [],
    sync: { ultimo: null, error: null, enCurso: false },
    form: null, nota: null, elegirPara: 'registro', busqueda: '',
    filtroAvance: 'todas', buscarAvance: '', filtroNotas: 'semana', detalle: null, instalar: null,
  };
  if (!E.disp) {
    E.disp = { id: L.idNuevo(), nombre: 'Celular ' + Math.random().toString(36).slice(2, 6).toUpperCase() };
    LS.guardar('mc_dispositivo', E.disp);
  }

  function obra() {
    return E.obras.find(function (o) { return o.id === E.activa; }) || null;
  }
  function k(n) { return 'mc_' + E.activa + '_' + n; }

  function ponerPartidas(p) {
    E.partidas = p;
    E.mapa = {};
    E.cal = p && p.extra && p.extra.cal ? p.extra.cal : null;
    E.conPlan = !!(p && p.lista && p.lista.some(function (x) { return x.ini && x.fin; }));
    if (p && p.lista) p.lista.forEach(function (x) { E.mapa[x.c] = x; });
  }

  function cargarObra() {
    ponerPartidas(LS.leer(k('partidas'), null));
    E.registros = LS.leer(k('registros'), {});
    E.notas = LS.leer(k('notas'), {});
    E.servidor = LS.leer(k('servidor'), []);
    E.recientes = LS.leer(k('recientes'), []);
    E.ubicaciones = LS.leer(k('ubicaciones'), []);
    E.sync = { ultimo: LS.leer(k('sync'), {}).ultimo || null, error: null, enCurso: false };
  }

  function guardarRegistros() { return LS.guardar(k('registros'), E.registros); }
  function guardarNotas() { return LS.guardar(k('notas'), E.notas); }

  function pendientes() {
    let n = 0;
    Object.keys(E.registros).forEach(function (id) { if (E.registros[id].pend) n++; });
    Object.keys(E.notas).forEach(function (id) { if (E.notas[id].pend) n++; });
    return n;
  }

  function calcAvance(hasta) {
    const lista = E.partidas ? E.partidas.lista : [];
    const regs = Object.keys(E.registros).map(function (id) { return E.registros[id]; });
    return L.avance(lista, E.partidas ? E.partidas.corte : null, E.servidor, regs, hasta);
  }

  /** Programado vs real de toda la obra a una fecha (null si el programa no envió la programación). */
  function planGlobal(fecha, av) {
    const ex = E.partidas && E.partidas.extra;
    if (!ex) return null;
    const pg = L.programadoGlobal(ex.prog, ex.cd, fecha, E.cal);
    if (!pg) return null;
    return { prog: pg.pct, real: av.global, dif: av.global - pg.pct };
  }

  /** Metrado anotado en una fecha por partida (de este celular y de los demás). */
  function anotadoEn(fecha, av) {
    const out = {};
    Object.keys(av.todos).forEach(function (id) {
      const r = av.todos[id];
      if (r.fecha === fecha && r.estado !== 'ANULADO') out[r.item] = (out[r.item] || 0) + r.cantidad;
    });
    return out;
  }

  function recordar(lista, valor, max) {
    if (!valor) return lista;
    const sin = lista.filter(function (x) { return x !== valor; });
    sin.unshift(valor);
    return sin.slice(0, max);
  }

  // ───────────────────────── avisos ─────────────────────────
  let tAviso = null;
  function aviso(texto, tipo) {
    const el = $('#aviso');
    if (!el) return;
    el.textContent = texto;
    el.className = 'aviso ' + (tipo || '');
    el.hidden = false;
    clearTimeout(tAviso);
    tAviso = setTimeout(function () { el.hidden = true; }, tipo === 'error' ? 6000 : 3000);
  }

  // ───────────────────────── conexión con el Sheet ─────────────────────────
  async function api(accion, datos, o) {
    o = o || obra();
    if (!o) throw new Error('No hay obra vinculada.');
    const ctrl = new AbortController();
    const t = setTimeout(function () { ctrl.abort(); }, 30000);
    try {
      const r = await fetch(o.url, {
        method: 'POST', redirect: 'follow', signal: ctrl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ accion: accion, clave: o.clave, obra: o.obra }, datos || {})),
      });
      const txt = await r.text();
      let j;
      try {
        j = JSON.parse(txt);
      } catch (e) {
        throw new Error('El Sheet no respondió bien. Revise que la aplicación web esté publicada para «Cualquier usuario».');
      }
      if (!j.ok) throw new Error(j.error || 'El Sheet devolvió un error.');
      return j;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Sin respuesta (señal débil). Se volverá a intentar.');
      if (e instanceof TypeError) throw new Error('Sin conexión. Se enviará cuando haya señal.');
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  async function actualizarPartidas(manual) {
    try {
      const res = await api('partidas');
      const p = {
        obra: res.obra, corte: res.corte || { fecha: '', val: '' }, version: res.version_partidas,
        recibido: new Date().toISOString(),
        extra: res.extra || null,
        lista: (res.partidas || []).map(function (f) {
          return { c: f[0], d: f[1], u: f[2], t: Number(f[3]) || 0, pu: Number(f[4]) || 0, v: Number(f[5]) || 0, g: f[6] || '',
                   ini: f[7] || '', fin: f[8] || '', dl: Number(f[9]) || 0, cr: Number(f[10]) || 0 };
        }),
      };
      ponerPartidas(p);
      LS.guardar(k('partidas'), p);
      const o = obra();
      if (o && res.obra && o.nombre !== res.obra) {
        o.nombre = res.obra;
        LS.guardar('mc_obras', E.obras);
      }
      if (manual) {
        aviso(p.lista.length ? p.lista.length + ' partidas actualizadas ✓'
                             : 'El programa aún no envió las partidas de esta obra.', p.lista.length ? 'ok' : 'alerta');
      }
      return true;
    } catch (e) {
      if (manual) aviso(e.message, 'error');
      return false;
    }
  }

  function aServidorR(r) {
    return {
      ID: r.id, FECHA: r.fecha, ITEM: r.item, DESCRIPCION: r.desc, UND: r.und, CANTIDAD: r.cantidad,
      MEDIDAS: r.medidas_txt || '', UBICACION: r.ubicacion || '', OBSERVACION: r.obs || '', ESTADO: r.estado,
      REGISTRADO: r.registrado, MODIFICADO: r.modificado, DISPOSITIVO: E.disp.nombre,
    };
  }
  function aServidorN(n) {
    return {
      ID: n.id, FECHA: n.fecha, TIPO: n.tipo, ITEM: n.item || '', TEXTO: n.texto, ESTADO: n.estado,
      REGISTRADO: n.registrado, MODIFICADO: n.modificado, DISPOSITIVO: E.disp.nombre,
    };
  }

  let tSync = null;
  function programarSync(ms) {
    clearTimeout(tSync);
    tSync = setTimeout(function () { sincronizar(false); }, ms || 1500);
  }

  async function sincronizar(manual) {
    const o = obra();
    if (!o || E.sync.enCurso) return;
    if (!navigator.onLine) {
      E.sync.error = 'Sin señal';
      pintarEstado();
      if (manual) aviso('Sin señal: se enviará solo cuando haya internet.', 'alerta');
      return;
    }
    const obraId = E.activa;
    const regs = [], notas = [], envR = {}, envN = {};
    Object.keys(E.registros).forEach(function (id) {
      const r = E.registros[id];
      if (r.pend) { regs.push(aServidorR(r)); envR[id] = r.modificado; }
    });
    Object.keys(E.notas).forEach(function (id) {
      const n = E.notas[id];
      if (n.pend) { notas.push(aServidorN(n)); envN[id] = n.modificado; }
    });
    E.sync.enCurso = true;
    pintarEstado();
    try {
      const res = await api('sincronizar', { registros: regs, notas: notas, dispositivo: E.disp.nombre }, o);
      if (obraId !== E.activa) return;
      // Solo se marca «enviado» si no se volvió a editar mientras se enviaba
      (res.recibidos_registros || []).forEach(function (id) {
        const r = E.registros[id];
        if (r && r.modificado === envR[id]) r.pend = false;
      });
      (res.recibidos_notas || []).forEach(function (id) {
        const n = E.notas[id];
        if (n && n.modificado === envN[id]) n.pend = false;
      });
      E.servidor = res.registros || [];
      guardarRegistros();
      guardarNotas();
      LS.guardar(k('servidor'), E.servidor);
      E.sync.ultimo = new Date().toISOString();
      E.sync.error = null;
      LS.guardar(k('sync'), { ultimo: E.sync.ultimo });
      if (res.version_partidas && (!E.partidas || res.version_partidas !== E.partidas.version)) {
        await actualizarPartidas(false);
      }
      if (manual) aviso(regs.length + notas.length ? 'Todo enviado al Sheet ✓' : 'Al día: no había nada por enviar ✓', 'ok');
    } catch (e) {
      E.sync.error = e.message;
      if (manual) aviso(e.message, 'error');
    } finally {
      E.sync.enCurso = false;
      pintarEstado();
      if (['hoy', 'avance', 'partida', 'mas', 'notas'].indexOf(E.vista) >= 0 && !escribiendo()) render();
    }
  }

  function escribiendo() {
    const a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
  }

  // ───────────────────────── navegación (botón atrás de Android) ─────────────────────────
  function ir(vista) {
    E.vista = vista;
    E.pila++;
    history.pushState({ vista: vista }, '');
    render();
    window.scrollTo(0, 0);
  }

  function volver(destino) {
    E.destino = destino || 'hoy';
    if (E.pila > 0) {
      E.saltando = true;
      history.go(-E.pila);
    } else {
      E.vista = E.destino;
      render();
    }
  }

  function irPestana(v) {
    if (E.pila > 0) return volver(v);
    E.vista = v;
    history.replaceState({ vista: v }, '');
    render();
    window.scrollTo(0, 0);
  }

  window.addEventListener('popstate', function (ev) {
    if (E.saltando) {
      E.saltando = false;
      E.pila = 0;
      E.vista = E.destino || 'hoy';
      history.replaceState({ vista: E.vista }, '');
      render();
      window.scrollTo(0, 0);
      return;
    }
    const sucio = (E.vista === 'form' && E.form && E.form.sucio) || (E.vista === 'nota' && E.nota && E.nota.sucio);
    if (sucio && !confirm('¿Salir sin guardar?')) {
      history.pushState({ vista: E.vista }, '');
      return;
    }
    E.pila = Math.max(0, E.pila - 1);
    E.vista = (ev.state && ev.state.vista) || 'hoy';
    render();
  });

  // ───────────────────────── pantalla ─────────────────────────
  function textoEstado() {
    const n = pendientes();
    if (E.sync.enCurso) return { cls: 'enviando', txt: '⟳ Enviando…' };
    if (n && E.sync.error) return { cls: 'pendiente', txt: '⏳ ' + n + ' por enviar' };
    if (n) return { cls: 'pendiente', txt: '⏳ ' + n + ' por enviar' };
    if (E.sync.error && !E.sync.ultimo) return { cls: 'pendiente', txt: '⚠ Sin enviar' };
    if (E.sync.ultimo) {
      const d = new Date(E.sync.ultimo);
      const hoy = L.hoyISO() === L.hoyISO(d);
      return { cls: 'ok', txt: '✓ ' + (hoy ? '' : L.fechaCorta(L.hoyISO(d)) + ' ') +
        String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') };
    }
    return { cls: 'ok', txt: '✓ Al día' };
  }

  function pintarEstado() {
    const el = $('#estado');
    if (!el) return;
    const s = textoEstado();
    el.className = 'estado ' + s.cls;
    el.textContent = s.txt;
  }

  function cabecera() {
    const o = obra();
    const s = textoEstado();
    return '<header class="cab"><div class="cab-obra" data-accion="tab" data-v="mas">' +
      '<small>Metrado de campo</small><b>' + esc(o ? o.nombre : 'Sin obra') + '</b></div>' +
      (o ? '<button id="estado" class="estado ' + s.cls + '" data-accion="sincronizar">' + esc(s.txt) + '</button>' : '') +
      '</header>';
  }

  function navegacion() {
    if (!obra() || ['form', 'nota', 'elegir', 'vincular'].indexOf(E.vista) >= 0) return '';
    const b = function (v, ico, txt) {
      const act = E.vista === v || (v === 'avance' && E.vista === 'partida');
      return '<button class="' + (act ? 'act' : '') + '" data-accion="tab" data-v="' + v + '"><span>' + ico +
        '</span>' + txt + '</button>';
    };
    return '<nav class="nav">' + b('hoy', '📅', 'Día') + b('avance', '📊', 'Avance') + b('notas', '📝', 'Notas') +
      b('mas', '⚙️', 'Más') + '</nav>';
  }

  function render() {
    const app = $('#app');
    if (!obra() && E.vista !== 'vincular') E.vista = 'vincular';
    const vista = VISTAS[E.vista] || VISTAS.hoy;
    app.innerHTML = cabecera() + '<main class="vista-' + E.vista + '">' + vista() + '</main>' + navegacion();
    if (DESPUES[E.vista]) DESPUES[E.vista]();
  }

  function sinPartidas() {
    return '<div class="vacio"><p><b>Aún no hay partidas en el celular.</b></p>' +
      '<p>En la PC, abra el programa → pestaña <b>Metrado de campo</b> → <b>Enviar partidas al celular</b>. ' +
      'Luego toque el botón de abajo (necesita señal).</p>' +
      '<button class="btn prim" data-accion="actualizar-partidas">Descargar partidas</button></div>';
  }

  /** Barra de avance; «marca» = dónde debería estar según el cronograma (raya negra). */
  function barra(pct, marca) {
    const p = Math.max(0, Math.min(100, pct));
    const atrasada = marca != null && pct + 0.5 < marca;
    return '<div class="barra"><i class="' + (pct > 100.0001 ? 'exceso' : pct >= 99.9999 ? 'lleno' : atrasada ? 'atraso' : '') +
      '" style="width:' + p.toFixed(1) + '%"></i>' +
      (marca != null ? '<b class="marca" style="left:' + Math.max(0, Math.min(100, marca)).toFixed(1) + '%"></b>' : '') +
      '</div>';
  }

  // ── plan del día (cronograma) ──
  function htmlPlanGlobal(fecha, pg) {
    if (!pg) return '';
    const atraso = pg.dif < -0.05;
    return '<div class="caja plan-global"><div class="pg-fila"><span>Programado al ' + L.fechaCorta(fecha).slice(0, 5) +
      '<b>' + L.fmt(pg.prog, 2) + ' %</b></span><span>Real<b class="' + (atraso ? 'rojo' : 'verde') + '">' +
      L.fmt(pg.real, 2) + ' %</b></span><span>' + (atraso ? 'Atraso' : 'Adelanto') + '<b class="' +
      (atraso ? 'rojo' : 'verde') + '">' + L.fmt(Math.abs(pg.dif), 2) + ' %</b></span></div>' +
      barra(pg.real, pg.prog) + '<small class="tenue">Raya negra = donde debería estar la obra según la programación. ' +
      'Avance ponderado por monto.</small></div>';
  }

  function tarjetaMeta(m) {
    const p = m.p;
    const u = esc(p.u);
    const pctReal = p.t > 0 ? m.real / p.t * 100 : 0;
    const linea = m.vencida
      ? '<small class="rojo">Debió terminar el ' + L.fechaCorta(p.fin) + ' · le falta ' + L.fmtCant(p.t - m.real) + ' ' + u + '</small>'
      : '<small>Meta diaria <b>' + L.fmtCant(m.plan.meta || m.plan.porDia) + '</b> ' + u + ' · anotado hoy <b>' +
        L.fmtCant(m.hoy) + '</b> · termina ' + L.fechaCorta(p.fin).slice(0, 5) + '</small>';
    const estado = m.atraso > Math.max(1e-6, p.t * 0.005)
      ? '<small class="rojo">Empezó el día con atraso de ' + L.fmtCant(m.atraso) + ' ' + u + '</small>'
      : '<small class="verde">Empezó el día al día</small>';
    const der = m.falta > 1e-9
      ? '<small>FALTA HOY</small><b>' + L.fmtCant(m.falta) + '</b><small>' + u + '</small>'
      : '<small>HOY</small><b class="verde">✓</b><small>al día</small>';
    const ops = L.opcionesRapidas(m);
    const rapido = ops.length ? '<div class="rapido"><span>⚡ Anotar el ' + L.fechaCorta(E.fecha).slice(0, 5) + ':</span>' +
      ops.map(function (o) {
        return '<button class="mini-btn" data-accion="rapido" data-c="' + esc(p.c) + '" data-cant="' + o.cant + '">' +
          esc(o.et) + ' <b>' + L.fmtCant(o.cant) + '</b></button>';
      }).join('') + '</div>' : '';
    return '<div class="tarjeta meta' + (m.atrasoPct > 0.5 ? ' atrasada' : '') + (m.falta <= 1e-9 ? ' cumplida' : '') +
      '" data-accion="metrar-plan" data-c="' + esc(p.c) + '"><div class="t-izq"><b>' + esc(p.c) + '</b>' +
      (m.critica ? ' <span class="chip critica">crítica</span>' : '') + ' <span class="desc">' + esc(p.d) + '</span>' +
      linea + estado + barra(pctReal, m.plan.pct) + '<small class="tenue">Lleva ' + L.fmtCant(m.real) + ' de ' +
      L.fmtCant(p.t) + ' ' + u + ' · al terminar el día debería llevar ' + L.fmtCant(m.plan.prog) + '</small>' + rapido +
      '</div><div class="t-der">' + der + '</div></div>';
  }

  function htmlPlanDelDia(fecha, av) {
    if (!E.partidas || !E.partidas.lista.length) return '';
    const pg = planGlobal(fecha, av);
    let h = htmlPlanGlobal(fecha, pg);
    if (!E.conPlan) {
      return h + (pg ? '<p class="tenue">Para ver la meta de cada partida, importe el cronograma (XML) en el programa ' +
        '(Partidas → Programación Mensual → Importar XML) y vuelva a «Enviar partidas al celular».</p>' : '');
    }
    const hechos = {};
    Object.keys(av.items).forEach(function (c) { hechos[c] = av.items[c].acum; });
    const metas = L.metasDelDia(E.partidas.lista, fecha, E.cal, hechos, anotadoEn(fecha, av));
    const atrasadas = metas.filter(function (m) { return m.atrasoPct > 0.5; }).length;
    h += '<h3>Meta del día · ' + metas.length + ' partida' + (metas.length === 1 ? '' : 's') +
      (atrasadas ? ' <span class="rojo">(' + atrasadas + ' atrasada' + (atrasadas === 1 ? '' : 's') + ')</span>' : '') + '</h3>';
    if (!metas.length) h += '<p class="tenue">Según el cronograma no hay partidas programadas este día.</p>';
    const ver = E.verTodoPlan ? metas : metas.slice(0, 6);
    ver.forEach(function (m) { h += tarjetaMeta(m); });
    if (metas.length > ver.length) {
      h += '<button class="btn ancho" data-accion="ver-todo-plan">Ver las ' + metas.length + ' partidas del día</button>';
    } else if (E.verTodoPlan && metas.length > 6) {
      h += '<button class="btn ancho" data-accion="ver-todo-plan">Mostrar menos</button>';
    }
    const prox = L.proximas(E.partidas.lista, fecha, 7);
    if (prox.length) {
      h += '<h3>Empiezan en los próximos 7 días</h3><div class="caja proximas">' + prox.slice(0, 12).map(function (p) {
        return '<div class="fila-prox"><span><b>' + esc(p.c) + '</b> ' + esc(p.d) + '</span><small>' +
          L.fechaCorta(p.ini).slice(0, 5) + ' · ' + L.fmtCant(p.t) + ' ' + esc(p.u) + '</small></div>';
      }).join('') + (prox.length > 12 ? '<small class="tenue">… y ' + (prox.length - 12) + ' más</small>' : '') + '</div>';
    }
    return h;
  }

  const VISTAS = {};
  const DESPUES = {};

  // ── vincular obra ──
  VISTAS.vincular = function () {
    const hay = E.obras.length > 0;
    return '<section class="caja"><h2>Vincular obra</h2>' +
      '<p>En la PC: programa → <b>Metrado de campo</b> → <b>Conexión</b> → <b>Enlace para el celular</b>. ' +
      'Abra ese enlace en este celular (por ejemplo, enviándoselo por WhatsApp) o péguelo aquí:</p>' +
      '<textarea id="txt-vinculo" rows="4" placeholder="Pegue aquí el enlace o el código"></textarea>' +
      '<button class="btn prim ancho" data-accion="vincular">Vincular</button>' +
      (hay ? '<button class="btn ancho" data-accion="tab" data-v="mas">Cancelar</button>' : '') +
      '</section>';
  };

  // ── día ──
  VISTAS.hoy = function () {
    const f = E.fecha;
    const regs = Object.keys(E.registros).map(function (id) { return E.registros[id]; })
      .filter(function (r) { return r.fecha === f && r.estado !== 'ANULADO'; })
      .sort(function (a, b) { return a.registrado < b.registrado ? -1 : 1; });
    const notas = Object.keys(E.notas).map(function (id) { return E.notas[id]; })
      .filter(function (n) { return n.fecha === f && n.estado !== 'ANULADO'; })
      .sort(function (a, b) { return a.registrado < b.registrado ? -1 : 1; });
    const esHoy = f === L.hoyISO();
    const partidas = {};
    regs.forEach(function (r) { partidas[r.item] = 1; });
    let h = '<div class="fecha-nav"><button data-accion="dia" data-n="-1">◀</button>' +
      '<label><span>' + (esHoy ? 'HOY · ' : '') + L.diaSemana(f) + '</span>' +
      '<input type="date" id="in-fecha" value="' + f + '"></label>' +
      '<button data-accion="dia" data-n="1">▶</button></div>';
    if (E.instalar) {
      h += '<div class="banner" data-accion="instalar">📲 Instale la app en su celular para usarla sin internet. <b>Instalar</b></div>';
    }
    let hNotas = '<h3>Notas para el cuaderno</h3>';
    if (!notas.length) hNotas += '<p class="tenue">Sin notas este día.</p>';
    notas.forEach(function (n) { hNotas += tarjetaNota(n); });
    if (!E.partidas || !E.partidas.lista.length) {
      return h + sinPartidas() + '<div class="acciones"><button class="btn" data-accion="nueva-nota">＋ Nota</button></div>' + hNotas;
    }
    h += '<p class="resumen">' + regs.length + ' metrado' + (regs.length === 1 ? '' : 's') + ' · ' +
      Object.keys(partidas).length + ' partida' + (Object.keys(partidas).length === 1 ? '' : 's') + ' · ' +
      notas.length + ' nota' + (notas.length === 1 ? '' : 's') + '</p>';
    h += '<div class="acciones"><button class="btn prim" data-accion="nuevo-registro">＋ Metrado</button>' +
      '<button class="btn" data-accion="nueva-nota">＋ Nota</button></div>';
    h += '<button class="btn ancho" data-accion="ver-resumen">📋 Resumen del día para el cuaderno de obra</button>';
    h += htmlPlanDelDia(f, calcAvance(f));
    h += '<h3>Metrados anotados</h3>';
    if (!regs.length) h += '<p class="tenue">Nada registrado este día.</p>';
    regs.forEach(function (r) {
      h += '<div class="tarjeta" data-accion="editar-registro" data-id="' + esc(r.id) + '">' +
        '<div class="t-izq"><b>' + esc(r.item) + '</b> <span class="desc">' + esc(r.desc) + '</span>' +
        (r.ubicacion || r.obs ? '<small>' + esc([r.ubicacion, r.obs].filter(Boolean).join(' · ')) + '</small>' : '') +
        (r.medidas_txt ? '<small class="tenue">' + esc(r.medidas_txt) + '</small>' : '') + '</div>' +
        '<div class="t-der"><b>' + L.fmtCant(r.cantidad) + '</b><small>' + esc(r.und) + '</small>' +
        '<small>' + (r.pend ? '⏳' : '✓') + '</small></div></div>';
    });
    return h + hNotas;
  };
  DESPUES.hoy = function () {
    const inp = $('#in-fecha');
    if (inp) inp.addEventListener('change', function () { if (inp.value) { E.fecha = inp.value; render(); } });
  };

  function tarjetaNota(n) {
    return '<div class="tarjeta nota" data-accion="editar-nota" data-id="' + esc(n.id) + '">' +
      '<div class="t-izq"><span class="chip">' + esc(n.tipo) + '</span>' +
      (n.item ? ' <b>' + esc(n.item) + '</b>' : '') +
      '<p>' + esc(n.texto).replace(/\n/g, '<br>') + '</p></div>' +
      '<div class="t-der"><small>' + (n.pend ? '⏳' : '✓') + '</small></div></div>';
  }

  // ── resumen del día para el cuaderno de obra ──
  function datosResumen() {
    const f = E.fecha;
    const av = calcAvance(f);
    const acum = {};
    Object.keys(av.items).forEach(function (c) { acum[c] = av.items[c].acum; });
    const notas = Object.keys(E.notas).map(function (id) { return E.notas[id]; });
    const res = L.resumenDia(E.partidas ? E.partidas.lista : [], f, av.todos, E.registros, notas, acum);
    const pg = planGlobal(f, av);
    const avance = pg ? { real: pg.real, prog: pg.prog } : (E.partidas ? { real: av.global, prog: null } : null);
    return { res: res, avance: avance, texto: L.textoResumen(res, obra() ? obra().nombre : '', avance) };
  }

  VISTAS.resumen = function () {
    const f = E.fecha;
    const d = datosResumen();
    let h = '<div class="fecha-nav"><button data-accion="dia" data-n="-1">◀</button>' +
      '<label><span>' + (f === L.hoyISO() ? 'HOY · ' : '') + L.diaSemana(f) + '</span>' +
      '<input type="date" id="in-fecha-res" value="' + f + '"></label>' +
      '<button data-accion="dia" data-n="1">▶</button></div>';
    h += '<h2 class="res-titulo">Resumen para el cuaderno de obra</h2>';
    if (d.avance) {
      h += '<div class="caja"><small>AVANCE FÍSICO ACUMULADO AL ' + L.fechaCorta(f) + '</small><p><b>' + L.fmt(d.avance.real, 2) +
        ' %</b>' + (d.avance.prog != null ? ' · programado ' + L.fmt(d.avance.prog, 2) + ' %' : '') + '</p></div>';
    }
    h += '<h3>Trabajos ejecutados · ' + d.res.partidas + ' partida' + (d.res.partidas === 1 ? '' : 's') + '</h3>';
    if (!d.res.grupos.length) h += '<p class="tenue">No se anotaron metrados este día.</p>';
    d.res.grupos.forEach(function (g) {
      if (g.g) h += '<p class="res-grupo">' + esc(g.g) + '</p>';
      g.filas.forEach(function (x) {
        h += '<div class="tarjeta res"><div class="t-izq"><b>' + esc(x.c) + '</b> <span class="desc">' + esc(x.d) + '</span>' +
          (x.total > 0 ? '<small class="tenue">Acumulado ' + L.fmtCant(x.acum) + ' de ' + L.fmtCant(x.total) + ' ' + esc(x.u) +
            ' (' + L.fmt(x.pct, 1) + ' %)</small>' : '') +
          (x.ubic.length ? '<small>' + esc(x.ubic.join(' · ')) + '</small>' : '') +
          x.obs.map(function (o) { return '<small>Obs.: ' + esc(o) + '</small>'; }).join('') + '</div>' +
          '<div class="t-der"><small>DEL DÍA</small><b>' + L.fmtCant(x.cant) + '</b><small>' + esc(x.u) +
          (x.n > 1 ? ' · ' + x.n + ' reg.' : '') + '</small></div></div>';
      });
    });
    h += '<h3>Ocurrencias · ' + d.res.notas.length + '</h3>';
    if (!d.res.notas.length) h += '<p class="tenue">Sin notas este día.</p>';
    d.res.notas.forEach(function (n) { h += tarjetaNota(n); });
    h += '<h3>Texto para copiar</h3><textarea id="txt-resumen" class="txt-resumen" rows="12" readonly>' + esc(d.texto) +
      '</textarea>';
    h += '<div class="acciones fijas"><button class="btn" data-accion="compartir-resumen">Compartir</button>' +
      '<button class="btn prim" data-accion="copiar-resumen">📋 Copiar</button></div>';
    return h;
  };
  DESPUES.resumen = function () {
    const inp = $('#in-fecha-res');
    if (inp) inp.addEventListener('change', function () { if (inp.value) { E.fecha = inp.value; render(); } });
  };

  // ── elegir partida ──
  function itemsBusqueda() {
    const av = calcAvance().items;
    const res = L.buscarPartidas(E.partidas ? E.partidas.lista : [], E.busqueda, E.recientes, 80);
    if (!res.length) return '<p class="tenue">No se encontró ninguna partida.</p>';
    return res.map(function (p) {
      const a = av[p.c] || { pct: 0 };
      const rec = !E.busqueda && E.recientes.indexOf(p.c) >= 0;
      return '<div class="tarjeta" data-accion="elegir-partida" data-c="' + esc(p.c) + '">' +
        '<div class="t-izq"><b>' + esc(p.c) + '</b>' + (rec ? ' <span class="chip">reciente</span>' : '') +
        ' <span class="desc">' + esc(p.d) + '</span>' + (p.g ? '<small class="tenue">' + esc(p.g) + '</small>' : '') +
        '</div><div class="t-der"><small>' + esc(p.u) + '</small><b class="' + (a.exceso ? 'rojo' : '') + '">' +
        L.fmt(a.pct, 0) + '%</b></div></div>';
    }).join('');
  }

  VISTAS.elegir = function () {
    if (!E.partidas || !E.partidas.lista.length) return sinPartidas();
    return '<div class="buscador"><input id="buscar" type="search" placeholder="Buscar por ítem o palabras (ej. concreto 210)" ' +
      'value="' + esc(E.busqueda) + '" autocomplete="off"></div><div id="resultados">' + itemsBusqueda() + '</div>' +
      '<button class="btn ancho" data-accion="atras">Cancelar</button>';
  };
  DESPUES.elegir = function () {
    const inp = $('#buscar');
    if (!inp) return;
    inp.addEventListener('input', function () {
      E.busqueda = inp.value;
      $('#resultados').innerHTML = itemsBusqueda();
    });
    if (!E.busqueda) inp.focus();
  };

  // ── formulario de metrado ──
  function lineaVacia() { return { d: '', n: '', l: '', a: '', h: '' }; }

  function nuevoRegistro(item) {
    E.form = { id: null, fecha: E.fecha, item: item || '', modo: 'cantidad', cantidad: '', lineas: [lineaVacia()],
               ubicacion: '', obs: '', sucio: false };
  }

  function editarRegistro(id) {
    const r = E.registros[id];
    if (!r) return;
    const conMedidas = r.medidas && r.medidas.length;
    E.form = {
      id: id, fecha: r.fecha, item: r.item, modo: conMedidas ? 'medidas' : 'cantidad',
      cantidad: conMedidas ? '' : String(r.cantidad),
      lineas: conMedidas ? r.medidas.map(function (x) { return { d: x.d, n: x.n, l: x.l, a: x.a, h: x.h }; }) : [lineaVacia()],
      ubicacion: r.ubicacion || '', obs: r.obs || '', sucio: false,
    };
  }

  function totalForm() {
    const f = E.form;
    if (f.modo === 'medidas') {
      const m = L.totalMedidas(f.lineas);
      return m.error ? { error: m.error } : { total: m.total, lineas: m.lineas };
    }
    const v = L.leerNumero(f.cantidad);
    if (v === null) return { error: 'Escriba la cantidad.' };
    if (isNaN(v)) return { error: 'La cantidad debe ser un número (ej. 12.50).' };
    return { total: L.redondear(v, 6) };
  }

  function infoPartida(p) {
    const a = calcAvance().items[p.c] || { acum: p.v, pct: 0, saldo: p.t, exceso: false };
    return '<div class="partida-sel" data-accion="cambiar-partida"><div><b>' + esc(p.c) + '</b> ' + esc(p.d) +
      (p.g ? '<small class="tenue">' + esc(p.g) + '</small>' : '') + '</div>' +
      '<div class="cifras"><span>Contratado<b>' + L.fmtCant(p.t) + ' ' + esc(p.u) + '</b></span>' +
      '<span>Acumulado<b class="' + (a.exceso ? 'rojo' : '') + '">' + L.fmtCant(a.acum) + '</b></span>' +
      '<span>Saldo<b>' + L.fmtCant(a.saldo) + '</b></span><span>Avance<b>' + L.fmt(a.pct, 1) + '%</b></span></div>' +
      barra(a.pct) + '<small class="tenue">Toque para cambiar de partida</small></div>';
  }

  function htmlLineas() {
    return E.form.lineas.map(function (ln, i) {
      const p = L.parcialLinea(ln);
      return '<div class="linea" data-i="' + i + '">' +
        '<div class="linea-cab"><input data-linea="' + i + '" data-campo="d" placeholder="Eje / tramo / elemento (opcional)" value="' +
        esc(ln.d) + '"><button class="mini" data-accion="quitar-linea" data-i="' + i + '">✕</button></div>' +
        '<div class="medidas">' +
        ['n', 'l', 'a', 'h'].map(function (c) {
          const et = { n: 'Veces', l: 'Largo', a: 'Ancho', h: 'Alto' }[c];
          return '<label>' + et + '<input inputmode="decimal" data-linea="' + i + '" data-campo="' + c + '" value="' +
            esc(ln[c]) + '"></label>';
        }).join('') +
        '</div><div class="parcial" id="parcial-' + i + '">= ' +
        (p === null ? '—' : isNaN(p) ? '¿?' : L.fmtCant(p)) + '</div></div>';
    }).join('');
  }

  VISTAS.form = function () {
    const f = E.form;
    if (!f) return '';
    const p = E.mapa[f.item];
    if (!p) return '<p class="tenue">La partida ' + esc(f.item) + ' ya no está en el presupuesto.</p>' +
      '<button class="btn ancho" data-accion="elegir-otra">Elegir partida</button>';
    const t = totalForm();
    let h = '<h2>' + (f.id ? 'Editar metrado' : 'Nuevo metrado') + '</h2>' + infoPartida(p);
    h += '<label class="campo">Fecha<input type="date" data-campo="fecha" value="' + esc(f.fecha) + '"></label>';
    h += '<div class="modo"><button class="' + (f.modo === 'cantidad' ? 'act' : '') + '" data-accion="modo" data-m="cantidad">Cantidad</button>' +
      '<button class="' + (f.modo === 'medidas' ? 'act' : '') + '" data-accion="modo" data-m="medidas">Con medidas</button></div>';
    if (f.modo === 'cantidad') {
      h += '<label class="campo grande">Cantidad (' + esc(p.u) + ')<input id="in-cantidad" inputmode="decimal" data-campo="cantidad" value="' +
        esc(f.cantidad) + '" placeholder="0.00"></label>';
    } else {
      h += '<p class="tenue">Escriba solo las medidas que use; las vacías no cuentan. Veces negativas = descuento.</p>' +
        '<div id="lineas">' + htmlLineas() + '</div>' +
        '<button class="btn ancho" data-accion="agregar-linea">＋ Otra línea</button>';
    }
    h += '<div class="total" id="total-form">' + (t.error ? '<span class="tenue">' + esc(t.error) + '</span>'
      : 'Total: <b>' + L.fmtCant(t.total) + ' ' + esc(p.u) + '</b>') + '</div>';
    h += '<div id="plan-form">' + htmlPlanForm() + '</div>';
    h += '<label class="campo">Ubicación (opcional)<input data-campo="ubicacion" list="lista-ubic" value="' +
      esc(f.ubicacion) + '" placeholder="Ej. Bloque A, 1er piso, eje 2-3"></label>' +
      '<datalist id="lista-ubic">' + E.ubicaciones.map(function (u) { return '<option value="' + esc(u) + '">'; }).join('') +
      '</datalist>';
    h += '<label class="campo">Observación de la partida (opcional)<textarea data-campo="obs" rows="2">' + esc(f.obs) +
      '</textarea></label>';
    h += '<div class="acciones fijas"><button class="btn" data-accion="atras">Cancelar</button>' +
      '<button class="btn prim" data-accion="guardar-registro">Guardar</button></div>';
    if (f.id) h += '<button class="btn peligro ancho" data-accion="borrar-registro">Eliminar este metrado</button>';
    return h;
  };
  DESPUES.form = function () {
    const c = $('#in-cantidad');
    if (c && !E.form.cantidad && !E.form.id) c.focus();
  };

  /** Debajo de la cantidad: cuánto se debía llevar hasta la fecha del metrado y cuánto falta (en rojo si falta). */
  function htmlPlanForm() {
    const f = E.form;
    const p = f && E.mapa[f.item];
    if (!p || !f.fecha) return '';
    const pl = L.planPartida(p, f.fecha, E.cal);
    if (!pl) return '';
    const u = esc(p.u);
    const dia = L.fechaCorta(f.fecha).slice(0, 5);
    if (f.fecha < p.ini) {
      return '<div class="plan-form bien">Según el cronograma esta partida empieza el <b>' + L.fechaCorta(p.ini) +
        '</b> (meta diaria ' + L.fmtCant(pl.porDia) + ' ' + u + ').</div>';
    }
    // Lo que se lleva hasta ese día, sin contar este mismo metrado si se está corrigiendo
    const corte = (E.partidas.corte && E.partidas.corte.fecha) || '';
    const cuenta = function (fecha) { return !corte || fecha > corte; };
    const it = calcAvance(f.fecha).items[p.c];
    let lleva = it ? it.acum : 0;
    const previo = f.id ? E.registros[f.id] : null;
    if (previo && previo.estado !== 'ANULADO' && previo.item === p.c && previo.fecha <= f.fecha && cuenta(previo.fecha)) {
      lleva -= Number(previo.cantidad) || 0;
    }
    lleva = L.redondear(lleva, 6);
    const tol = Math.max(1e-6, (Number(p.t) || 0) * 0.001);
    const falta = L.redondear(pl.prog - lleva, 6);
    const t = totalForm();
    const nuevo = !t.error && cuenta(f.fecha) ? t.total : 0;
    let h = '<div class="plan-form ' + (falta > tol ? 'mal' : 'bien') + '">Hasta el ' + dia + ' debía llevar <b>' +
      L.fmtCant(pl.prog) + ' ' + u + '</b> · lleva <b>' + L.fmtCant(lleva) + '</b>';
    h += falta > tol ? '<br>Faltan <b>' + L.fmtCant(falta) + ' ' + u + '</b> para estar al día'
                     : '<br>✓ Ya está al día (meta diaria ' + L.fmtCant(pl.porDia) + ' ' + u + ')';
    if (nuevo > 0) {
      const resto = L.redondear(pl.prog - lleva - nuevo, 6);
      h += '<small>Con esta cantidad llegaría a ' + L.fmtCant(lleva + nuevo) + ' → ' +
        (resto > tol ? 'aún faltarían ' + L.fmtCant(resto) + ' ' + u : 'queda al día ✓') + '</small>';
    }
    return h + '</div>';
  }

  function refrescarTotal() {
    const f = E.form;
    const p = E.mapa[f.item];
    const t = totalForm();
    const el = $('#total-form');
    if (el && p) el.innerHTML = t.error ? '<span class="tenue">' + esc(t.error) + '</span>'
      : 'Total: <b>' + L.fmtCant(t.total) + ' ' + esc(p.u) + '</b>';
    const pf = $('#plan-form');
    if (pf) pf.innerHTML = htmlPlanForm();
    if (f.modo === 'medidas') {
      f.lineas.forEach(function (ln, i) {
        const pe = $('#parcial-' + i);
        if (!pe) return;
        const v = L.parcialLinea(ln);
        pe.textContent = '= ' + (v === null ? '—' : isNaN(v) ? '¿?' : L.fmtCant(v));
      });
    }
  }

  function guardarRegistro() {
    const f = E.form;
    const p = E.mapa[f.item];
    if (!p) return aviso('Elija la partida.', 'error');
    if (!f.fecha) return aviso('Elija la fecha.', 'error');
    const t = totalForm();
    if (t.error) return aviso(t.error, 'error');
    if (!(t.total > 0)) return aviso('La cantidad debe ser mayor que 0.', 'error');
    if (f.fecha > L.hoyISO() && !confirm('La fecha es posterior a hoy. ¿Guardar igual?')) return;
    // ¿Se pasa del metrado contratado?
    const corte = (E.partidas.corte && E.partidas.corte.fecha) || '';
    const cuenta = function (fecha) { return !corte || fecha > corte; };
    const a = calcAvance().items[p.c] || { acum: p.v };
    let acum = a.acum;
    const previo = f.id ? E.registros[f.id] : null;
    if (previo && previo.estado !== 'ANULADO' && previo.item === p.c && cuenta(previo.fecha)) acum -= previo.cantidad;
    if (cuenta(f.fecha)) acum += t.total;
    acum = L.redondear(acum, 6);
    if (p.t > 0 && acum > p.t + 1e-6 && !confirm('Con esto el acumulado (' + L.fmtCant(acum) + ' ' + p.u +
        ') SUPERA el metrado contratado (' + L.fmtCant(p.t) + ' ' + p.u + ').\n\n¿Guardar igual?')) return;
    const ahora = new Date().toISOString();
    const id = f.id || L.idNuevo(E.disp.id.slice(-4));
    E.registros[id] = {
      id: id, fecha: f.fecha, item: p.c, desc: p.d, und: p.u, cantidad: t.total,
      medidas: f.modo === 'medidas' ? t.lineas : null,
      medidas_txt: f.modo === 'medidas' ? L.textoMedidas(t.lineas) : '',
      ubicacion: f.ubicacion.trim(), obs: f.obs.trim(), estado: 'ACTIVO',
      registrado: previo ? previo.registrado : ahora, modificado: ahora, pend: true,
    };
    if (!guardarRegistros()) return;
    E.recientes = recordar(E.recientes, p.c, 12);
    LS.guardar(k('recientes'), E.recientes);
    if (f.ubicacion.trim()) {
      E.ubicaciones = recordar(E.ubicaciones, f.ubicacion.trim(), 30);
      LS.guardar(k('ubicaciones'), E.ubicaciones);
    }
    E.fecha = f.fecha;
    E.form = null;
    aviso('Guardado ✓ ' + L.fmtCant(t.total) + ' ' + p.u + ' — ' + p.c, 'ok');
    volver('hoy');
    programarSync(1200);
  }

  function borrarRegistro() {
    const f = E.form;
    const r = f && E.registros[f.id];
    if (!r || !confirm('¿Eliminar este metrado?')) return;
    r.estado = 'ANULADO';
    r.modificado = new Date().toISOString();
    r.pend = true;
    guardarRegistros();
    E.form = null;
    aviso('Metrado eliminado', 'ok');
    volver('hoy');
    programarSync(1200);
  }

  // ── avance ──
  function listaAvance(av) {
    const q = L.normalizar(E.buscarAvance);
    // Se compara con lo programado hasta AYER (lo de hoy todavía se está haciendo)
    const ayer = L.sumarDias(L.hoyISO(), -1);
    const planes = {};
    const atrasada = {};
    E.partidas.lista.forEach(function (p) {
      const pl = L.planPartida(p, ayer, E.cal);
      planes[p.c] = pl;
      atrasada[p.c] = !!pl && !L.esContinua(p, pl) && pl.prog - av.items[p.c].acum > Math.max(1e-6, p.t * 0.005);
    });
    const lista = E.partidas.lista.filter(function (p) {
      const a = av.items[p.c];
      if (q && L.normalizar(p.c + ' ' + p.d + ' ' + p.g).indexOf(q) < 0) return false;
      if (E.filtroAvance === 'atrasadas') return atrasada[p.c];
      if (E.filtroAvance === 'avance') return a.acum > 0;
      if (E.filtroAvance === 'campo') return a.campo > 0;
      if (E.filtroAvance === 'exceso') return a.exceso;
      if (E.filtroAvance === 'sin') return a.acum <= 0;
      return true;
    });
    let h = '';
    if (!lista.length) h += '<p class="tenue">Ninguna partida en este filtro.</p>';
    lista.slice(0, 400).forEach(function (p) {
      const a = av.items[p.c];
      const pl = planes[p.c];
      h += '<div class="fila-av" data-accion="ver-partida" data-c="' + esc(p.c) + '">' +
        '<div class="fa-cab"><b>' + esc(p.c) + '</b><span class="desc">' + esc(p.d) + '</span>' +
        '<b class="' + (a.exceso ? 'rojo' : '') + '">' + L.fmt(a.pct, 1) + '%</b></div>' + barra(a.pct, pl ? pl.pct : null) +
        '<small>' + L.fmtCant(a.acum) + ' / ' + L.fmtCant(p.t) + ' ' + esc(p.u) +
        (a.campo ? ' · campo +' + L.fmtCant(a.campo) : '') + ' · saldo ' + L.fmtCant(a.saldo) +
        (pl && (pl.pct > 0 || a.acum > 0) ? ' · <span class="' + (atrasada[p.c] ? 'rojo' : '') + '">a ayer debía ' +
          L.fmt(pl.pct, 0) + '%</span>' : '') + '</small></div>';
    });
    return h;
  }

  VISTAS.avance = function () {
    if (!E.partidas || !E.partidas.lista.length) return sinPartidas();
    const av = calcAvance();
    const c = E.partidas.corte || {};
    const chip = function (v, t) {
      return '<button class="' + (E.filtroAvance === v ? 'act' : '') + '" data-accion="filtro-avance" data-f="' + v + '">' + t + '</button>';
    };
    const pg = planGlobal(L.hoyISO(), av);
    let h = '<div class="caja global"><small>AVANCE FÍSICO (ponderado por monto)</small><b>' + L.fmt(av.global, 2) + ' %</b>' +
      barra(av.global, pg ? pg.prog : null) +
      (pg ? '<small>Programado a hoy: <b class="' + (pg.dif < -0.05 ? 'rojo' : 'verde') + '">' + L.fmt(pg.prog, 2) + ' %</b> → ' +
        (pg.dif < -0.05 ? 'atraso ' : 'adelanto ') + L.fmt(Math.abs(pg.dif), 2) + ' %</small>' : '') +
      '<small class="tenue">Valorizado ' + (c.val ? 'hasta la Val. N° ' + esc(c.val) : '') +
      (c.fecha ? ' (al ' + L.fechaCorta(c.fecha) + ')' : '') + ' + metrado de campo posterior</small></div>';
    h += '<div class="buscador"><input id="buscar-avance" type="search" placeholder="Buscar partida" value="' +
      esc(E.buscarAvance) + '"></div>';
    h += '<div class="chips">' + chip('todas', 'Todas') + (E.conPlan ? chip('atrasadas', 'Atrasadas') : '') +
      chip('campo', 'Con campo') + chip('avance', 'Con avance') + chip('exceso', 'Excedidas') +
      chip('sin', 'Sin iniciar') + '</div>';
    return h + '<div id="lista-avance">' + listaAvance(av) + '</div>';
  };
  DESPUES.avance = function () {
    const inp = $('#buscar-avance');
    if (!inp) return;
    inp.addEventListener('input', function () {
      E.buscarAvance = inp.value;
      $('#lista-avance').innerHTML = listaAvance(calcAvance());
    });
  };

  VISTAS.partida = function () {
    const p = E.mapa[E.detalle];
    if (!p) return '<p class="tenue">Partida no encontrada.</p>';
    const av = calcAvance();
    const corte = (E.partidas.corte && E.partidas.corte.fecha) || '';
    const regs = Object.keys(av.todos).map(function (id) { return av.todos[id]; })
      .filter(function (r) { return r.item === p.c && r.estado !== 'ANULADO'; })
      .sort(function (a, b) { return a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0; });
    let h = infoPartida(p).replace('data-accion="cambiar-partida"', '').replace('<small class="tenue">Toque para cambiar de partida</small>', '');
    h += '<p class="tenue">Valorizado hasta el corte: <b>' + L.fmtCant(p.v) + ' ' + esc(p.u) + '</b>. ' +
      'Campo posterior: <b>' + L.fmtCant(av.items[p.c].campo) + '</b>.</p>';
    const pl = L.planPartida(p, L.hoyISO(), E.cal);
    if (pl) {
      const plAyer = L.planPartida(p, L.sumarDias(L.hoyISO(), -1), E.cal);
      const atraso = plAyer.prog - av.items[p.c].acum;
      h += '<div class="caja"><small>CRONOGRAMA' + (Number(p.cr) ? ' · <span class="rojo">ruta crítica</span>' : '') +
        '</small><p>Del <b>' + L.fechaCorta(p.ini) + '</b> al <b>' + L.fechaCorta(p.fin) + '</b> (' + pl.dias + ' días)</p>' +
        '<p>Meta diaria: <b>' + L.fmtCant(pl.porDia) + ' ' + esc(p.u) + '</b></p>' +
        '<p>Hasta ayer debía llevar <b>' + L.fmtCant(plAyer.prog) + '</b> · lleva <b>' + L.fmtCant(av.items[p.c].acum) +
        '</b> · al terminar hoy debería llevar <b>' + L.fmtCant(pl.prog) + '</b> (' + L.fmt(pl.pct, 1) + ' %)</p>' +
        (atraso > Math.max(1e-6, p.t * 0.005) ? '<p class="rojo">Atraso: ' + L.fmtCant(atraso) + ' ' + esc(p.u) + '</p>'
          : '<p class="verde">Al día</p>') + '</div>';
    }
    h += '<div class="acciones"><button class="btn prim" data-accion="metrar-esta" data-c="' + esc(p.c) + '">＋ Metrar esta partida</button></div>';
    h += '<h3>Registros de campo</h3>';
    if (!regs.length) h += '<p class="tenue">Sin registros.</p>';
    regs.forEach(function (r) {
      const loc = E.registros[r.id];
      const val = corte && r.fecha <= corte;
      h += '<div class="tarjeta ' + (val ? 'tenue' : '') + '" ' + (loc ? 'data-accion="editar-registro" data-id="' + esc(r.id) + '"' : '') + '>' +
        '<div class="t-izq"><b>' + L.fechaCorta(r.fecha) + '</b>' + (val ? ' <span class="chip">ya valorizado</span>' : '') +
        (loc && (loc.ubicacion || loc.obs) ? '<small>' + esc([loc.ubicacion, loc.obs].filter(Boolean).join(' · ')) + '</small>' : '') +
        (!loc ? '<small class="tenue">registrado en otro celular</small>' : '') + '</div>' +
        '<div class="t-der"><b>' + L.fmtCant(r.cantidad) + '</b><small>' + (loc ? (loc.pend ? '⏳' : '✓') : '') + '</small></div></div>';
    });
    return h;
  };

  // ── notas ──
  function notasFiltradas() {
    const hoy = L.hoyISO();
    const desde = E.filtroNotas === 'hoy' ? hoy : E.filtroNotas === 'semana' ? L.sumarDias(hoy, -6) : '';
    return Object.keys(E.notas).map(function (id) { return E.notas[id]; })
      .filter(function (n) { return n.estado !== 'ANULADO' && (!desde || n.fecha >= desde); })
      .sort(function (a, b) { return a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : (a.registrado < b.registrado ? -1 : 1); });
  }

  VISTAS.notas = function () {
    const lista = notasFiltradas();
    const chip = function (v, t) {
      return '<button class="' + (E.filtroNotas === v ? 'act' : '') + '" data-accion="filtro-notas" data-f="' + v + '">' + t + '</button>';
    };
    let h = '<div class="acciones"><button class="btn prim" data-accion="nueva-nota">＋ Nota</button>' +
      '<button class="btn" data-accion="compartir-notas">Compartir</button></div>';
    h += '<div class="chips">' + chip('hoy', 'Hoy') + chip('semana', 'Últimos 7 días') + chip('todas', 'Todas') + '</div>';
    if (!lista.length) h += '<p class="tenue">No hay notas en este filtro.</p>';
    let fecha = null;
    lista.forEach(function (n) {
      if (n.fecha !== fecha) {
        fecha = n.fecha;
        h += '<h3>' + L.diaSemana(fecha) + ' ' + L.fechaCorta(fecha) + '</h3>';
      }
      h += tarjetaNota(n);
    });
    return h;
  };

  function textoNotas(lista) {
    let fecha = null, t = '';
    lista.slice().reverse().forEach(function (n) {
      if (n.fecha !== fecha) {
        fecha = n.fecha;
        t += (t ? '\n' : '') + L.fechaCorta(fecha) + '\n';
      }
      t += '- [' + n.tipo + ']' + (n.item ? ' (Partida ' + n.item + ')' : '') + ' ' + n.texto + '\n';
    });
    return t;
  }

  function nuevaNota() {
    E.nota = { id: null, fecha: E.vista === 'hoy' ? E.fecha : L.hoyISO(), tipo: TIPOS_NOTA[0], item: '', texto: '', sucio: false };
  }

  VISTAS.nota = function () {
    const n = E.nota;
    if (!n) return '';
    const p = n.item ? E.mapa[n.item] : null;
    return '<h2>' + (n.id ? 'Editar nota' : 'Nueva nota') + '</h2>' +
      '<label class="campo">Fecha<input type="date" data-campo-nota="fecha" value="' + esc(n.fecha) + '"></label>' +
      '<label class="campo">Tipo<select data-campo-nota="tipo">' + TIPOS_NOTA.map(function (t) {
        return '<option' + (t === n.tipo ? ' selected' : '') + '>' + esc(t) + '</option>';
      }).join('') + '</select></label>' +
      '<div class="campo">Partida (opcional)<div class="fila-boton">' +
      (n.item ? '<span><b>' + esc(n.item) + '</b> ' + esc(p ? p.d : '') + '</span><button class="mini" data-accion="quitar-partida-nota">✕</button>'
        : '<button class="btn" data-accion="elegir-partida-nota">Elegir partida</button>') + '</div></div>' +
      '<label class="campo">Texto<textarea id="in-texto" data-campo-nota="texto" rows="6" placeholder="Qué pasó, qué se pidió, qué falta…">' +
      esc(n.texto) + '</textarea></label>' +
      '<div class="acciones fijas"><button class="btn" data-accion="atras">Cancelar</button>' +
      '<button class="btn prim" data-accion="guardar-nota">Guardar</button></div>' +
      (n.id ? '<button class="btn peligro ancho" data-accion="borrar-nota">Eliminar esta nota</button>' : '');
  };
  DESPUES.nota = function () {
    const t = $('#in-texto');
    if (t && !E.nota.texto) t.focus();
  };

  function guardarNota() {
    const n = E.nota;
    if (!n.texto.trim()) return aviso('Escriba el texto de la nota.', 'error');
    if (!n.fecha) return aviso('Elija la fecha.', 'error');
    const ahora = new Date().toISOString();
    const id = n.id || L.idNuevo(E.disp.id.slice(-4));
    const previo = E.notas[id];
    E.notas[id] = {
      id: id, fecha: n.fecha, tipo: n.tipo, item: n.item || '', texto: n.texto.trim(), estado: 'ACTIVO',
      registrado: previo ? previo.registrado : ahora, modificado: ahora, pend: true,
    };
    if (!guardarNotas()) return;
    E.nota = null;
    aviso('Nota guardada ✓', 'ok');
    volver(E.vistaNotaOrigen || 'notas');
    programarSync(1200);
  }

  // ── más ──
  VISTAS.mas = function () {
    const o = obra();
    const c = (E.partidas && E.partidas.corte) || {};
    const n = pendientes();
    let h = '<section class="caja"><h2>' + esc(o ? o.nombre : '') + '</h2>' +
      '<p>' + (E.partidas ? E.partidas.lista.length : 0) + ' partidas' +
      (c.val ? ' · valorizado hasta la Val. N° ' + esc(c.val) : '') + (c.fecha ? ' (al ' + L.fechaCorta(c.fecha) + ')' : '') + '</p>' +
      '<p>Por enviar: <b>' + n + '</b>' + (E.sync.ultimo ? ' · último envío: ' + new Date(E.sync.ultimo).toLocaleString('es-PE') : '') + '</p>' +
      (E.sync.error ? '<p class="rojo">' + esc(E.sync.error) + '</p>' : '') +
      '<button class="btn prim ancho" data-accion="sincronizar">Enviar ahora</button>' +
      '<button class="btn ancho" data-accion="actualizar-partidas">Actualizar partidas</button>' +
      '<button class="btn ancho" data-accion="recuperar">Recuperar datos del Sheet</button>' +
      '<button class="btn ancho" data-accion="copia">Guardar copia en el celular</button></section>';
    if (E.instalar) h += '<button class="btn prim ancho" data-accion="instalar">📲 Instalar la app</button>';
    h += '<section class="caja"><h3>Este celular</h3><label class="campo">Nombre (aparece en el Sheet)' +
      '<input id="in-disp" value="' + esc(E.disp.nombre) + '"></label>' +
      '<button class="btn ancho" data-accion="guardar-disp">Guardar nombre</button></section>';
    h += '<section class="caja"><h3>Obras en este celular</h3>';
    E.obras.forEach(function (x) {
      h += '<div class="fila-boton"><span>' + (x.id === E.activa ? '● ' : '') + esc(x.nombre) + '</span>' +
        (x.id === E.activa ? '' : '<button class="btn" data-accion="usar-obra" data-id="' + esc(x.id) + '">Usar</button>') + '</div>';
    });
    h += '<button class="btn ancho" data-accion="otra-obra">＋ Vincular otra obra</button>' +
      '<button class="btn peligro ancho" data-accion="quitar-obra">Quitar esta obra del celular</button></section>';
    h += '<section class="caja"><h3>La app</h3><p>Versión instalada: <b>' + VERSION_APP + '</b></p>' +
      '<p class="tenue">Dirección: ' + esc(location.origin + location.pathname) + '</p>' +
      '<button class="btn ancho" data-accion="buscar-actualizacion">Buscar actualización</button></section>';
    return h;
  };

  async function recuperar() {
    if (!confirm('Se copiarán al celular los metrados y notas que están en el Sheet y faltan aquí. ¿Continuar?')) return;
    try {
      const res = await api('descargar');
      let nr = 0, nn = 0;
      (res.registros || []).forEach(function (x) {
        if (E.registros[x.ID]) return;
        E.registros[x.ID] = {
          id: x.ID, fecha: x.FECHA, item: x.ITEM, desc: x.DESCRIPCION, und: x.UND, cantidad: Number(x.CANTIDAD) || 0,
          medidas: null, medidas_txt: x.MEDIDAS || '', ubicacion: x.UBICACION || '', obs: x.OBSERVACION || '',
          estado: x.ESTADO || 'ACTIVO', registrado: x.REGISTRADO || '', modificado: x.MODIFICADO || '', pend: false,
        };
        nr++;
      });
      (res.notas || []).forEach(function (x) {
        if (E.notas[x.ID]) return;
        E.notas[x.ID] = {
          id: x.ID, fecha: x.FECHA, tipo: x.TIPO, item: x.ITEM || '', texto: x.TEXTO || '', estado: x.ESTADO || 'ACTIVO',
          registrado: x.REGISTRADO || '', modificado: x.MODIFICADO || '', pend: false,
        };
        nn++;
      });
      guardarRegistros();
      guardarNotas();
      aviso('Recuperados: ' + nr + ' metrados y ' + nn + ' notas ✓', 'ok');
      render();
    } catch (e) {
      aviso(e.message, 'error');
    }
  }

  function copia() {
    const o = obra();
    const datos = { app: 'metrado-campo', version: VERSION_APP, obra: o ? o.nombre : '', fecha: new Date().toISOString(),
                    registros: E.registros, notas: E.notas };
    const blob = new Blob([JSON.stringify(datos, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'metrado_campo_' + L.hoyISO() + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  async function vincular(texto) {
    let v;
    try {
      v = L.decodificarVinculo(texto);
    } catch (e) {
      aviso(e.message, 'error');
      return;
    }
    const id = L.hashTexto(v.u + '|' + v.b);
    let o = E.obras.find(function (x) { return x.id === id; });
    if (o) {
      o.clave = v.k;
      o.nombre = v.o || o.nombre;
    } else {
      o = { id: id, url: v.u, clave: v.k, obra: v.b, nombre: v.o || 'Obra' };
      E.obras.push(o);
    }
    LS.guardar('mc_obras', E.obras);
    E.activa = id;
    LS.guardar('mc_activa', id);
    cargarObra();
    E.pila = 0;
    E.vista = 'hoy';
    history.replaceState({ vista: 'hoy' }, '', location.pathname + location.search);
    render();
    aviso('Obra vinculada: ' + o.nombre + '. Descargando partidas…', 'ok');
    if (navigator.onLine) {
      await actualizarPartidas(true);
      render();
      programarSync(800);
    } else {
      aviso('Obra vinculada. Las partidas se descargarán cuando haya señal.', 'alerta');
    }
  }

  // ───────────────────────── acciones (toques) ─────────────────────────
  const ACC = {
    tab: function (el) { irPestana(el.dataset.v); },
    atras: function () { history.back(); },
    sincronizar: function () { sincronizar(true); },
    'actualizar-partidas': async function () { await actualizarPartidas(true); render(); },
    dia: function (el) { E.fecha = L.sumarDias(E.fecha, Number(el.dataset.n)); render(); },
    'nuevo-registro': function () { E.elegirPara = 'registro'; E.busqueda = ''; nuevoRegistro(''); ir('elegir'); },
    'elegir-partida': function (el) {
      const c = el.dataset.c;
      if (E.elegirPara === 'nota') {
        E.nota.item = c;
        E.nota.sucio = true;
        history.back();
        return;
      }
      if (!E.form) nuevoRegistro(c);
      E.form.item = c;
      if (E.form.cambiando) {
        E.form.cambiando = false;
        E.form.sucio = true;
        history.back();
        return;
      }
      E.vista = 'form';
      history.replaceState({ vista: 'form' }, '');
      render();
      window.scrollTo(0, 0);
    },
    'cambiar-partida': function () { E.elegirPara = 'registro'; E.form.cambiando = true; E.busqueda = ''; ir('elegir'); },
    'elegir-otra': function () { E.elegirPara = 'registro'; E.form.cambiando = true; E.busqueda = ''; ir('elegir'); },
    'editar-registro': function (el) { editarRegistro(el.dataset.id); if (E.form) ir('form'); },
    'metrar-esta': function (el) { nuevoRegistro(el.dataset.c); E.form.fecha = L.hoyISO(); ir('form'); },
    'metrar-plan': function (el) { nuevoRegistro(el.dataset.c); ir('form'); },
    'ver-todo-plan': function () { E.verTodoPlan = !E.verTodoPlan; render(); },
    rapido: function (el) {
      const p = E.mapa[el.dataset.c];
      const cant = L.redondear(Number(el.dataset.cant), 6);
      if (!p || !(cant > 0)) return;
      if (!confirm('¿Anotar ' + L.fmtCant(cant) + ' ' + p.u + ' de la partida ' + p.c + '\n' + p.d + '\n\nel ' +
                   L.diaSemana(E.fecha) + ' ' + L.fechaCorta(E.fecha) + '?')) return;
      const ahora = new Date().toISOString();
      const id = L.idNuevo(E.disp.id.slice(-4));
      E.registros[id] = {
        id: id, fecha: E.fecha, item: p.c, desc: p.d, und: p.u, cantidad: cant, medidas: null, medidas_txt: '',
        ubicacion: '', obs: '', estado: 'ACTIVO', registrado: ahora, modificado: ahora, pend: true,
      };
      if (!guardarRegistros()) return;
      E.recientes = recordar(E.recientes, p.c, 12);
      LS.guardar(k('recientes'), E.recientes);
      aviso('Anotado ✓ ' + L.fmtCant(cant) + ' ' + p.u + ' — ' + p.c + ' el ' + L.fechaCorta(E.fecha).slice(0, 5) +
            ' (tóquelo en la lista para corregir)', 'ok');
      render();
      programarSync(1200);
    },
    'ver-resumen': function () { ir('resumen'); },
    'copiar-resumen': async function () {
      const t = $('#txt-resumen');
      if (!t) return;
      try {
        await navigator.clipboard.writeText(t.value);
        aviso('Resumen copiado ✓ Péguelo donde quiera.', 'ok');
      } catch (e) {
        t.focus();
        t.select();
        aviso('Mantenga presionado el texto y elija «Copiar».', 'alerta');
      }
    },
    'compartir-resumen': async function () {
      const t = $('#txt-resumen');
      if (!t) return;
      try {
        if (navigator.share) {
          await navigator.share({ text: t.value });
          return;
        }
        await navigator.clipboard.writeText(t.value);
        aviso('Resumen copiado ✓', 'ok');
      } catch (e) { /* canceló */ }
    },
    'buscar-actualizacion': async function () {
      if (!navigator.onLine) return aviso('Sin señal: no se puede buscar la versión nueva.', 'alerta');
      aviso('Buscando versión nueva…');
      try {
        if (E.sw) await E.sw.update();
      } catch (e) { /* nada */ }
      // Si había versión nueva, la app se recarga sola; si no, se recarga para traer los archivos más recientes
      setTimeout(function () { location.reload(); }, 2500);
    },
    modo: function (el) {
      const m = el.dataset.m;
      if (E.form.modo === m) return;
      // Pasar lo escrito: total de medidas → cantidad
      if (m === 'cantidad') {
        const t = L.totalMedidas(E.form.lineas);
        if (!t.error && !E.form.cantidad) E.form.cantidad = String(t.total);
      }
      E.form.modo = m;
      E.form.sucio = true;
      render();
    },
    'agregar-linea': function () { E.form.lineas.push(lineaVacia()); render(); },
    'quitar-linea': function (el) {
      const i = Number(el.dataset.i);
      E.form.lineas.splice(i, 1);
      if (!E.form.lineas.length) E.form.lineas.push(lineaVacia());
      E.form.sucio = true;
      render();
    },
    'guardar-registro': guardarRegistro,
    'borrar-registro': borrarRegistro,
    'filtro-avance': function (el) { E.filtroAvance = el.dataset.f; render(); },
    'ver-partida': function (el) { E.detalle = el.dataset.c; ir('partida'); },
    'nueva-nota': function () { E.vistaNotaOrigen = E.vista === 'hoy' ? 'hoy' : 'notas'; nuevaNota(); ir('nota'); },
    'editar-nota': function (el) {
      const n = E.notas[el.dataset.id];
      if (!n) return;
      E.vistaNotaOrigen = E.vista === 'hoy' ? 'hoy' : 'notas';
      E.nota = { id: n.id, fecha: n.fecha, tipo: n.tipo, item: n.item, texto: n.texto, sucio: false };
      ir('nota');
    },
    'elegir-partida-nota': function () { E.elegirPara = 'nota'; E.busqueda = ''; ir('elegir'); },
    'quitar-partida-nota': function () { E.nota.item = ''; E.nota.sucio = true; render(); },
    'guardar-nota': guardarNota,
    'borrar-nota': function () {
      const n = E.notas[E.nota.id];
      if (!n || !confirm('¿Eliminar esta nota?')) return;
      n.estado = 'ANULADO';
      n.modificado = new Date().toISOString();
      n.pend = true;
      guardarNotas();
      E.nota = null;
      aviso('Nota eliminada', 'ok');
      volver(E.vistaNotaOrigen || 'notas');
      programarSync(1200);
    },
    'filtro-notas': function (el) { E.filtroNotas = el.dataset.f; render(); },
    'compartir-notas': async function () {
      const lista = notasFiltradas();
      if (!lista.length) return aviso('No hay notas para compartir.', 'alerta');
      const texto = 'NOTAS DE OBRA — ' + (obra() ? obra().nombre : '') + '\n\n' + textoNotas(lista);
      try {
        if (navigator.share) {
          await navigator.share({ text: texto });
          return;
        }
        await navigator.clipboard.writeText(texto);
        aviso('Notas copiadas: péguelas donde quiera.', 'ok');
      } catch (e) { /* el usuario canceló */ }
    },
    vincular: function () { vincular($('#txt-vinculo').value); },
    recuperar: recuperar,
    copia: copia,
    'guardar-disp': function () {
      const v = $('#in-disp').value.trim();
      if (!v) return;
      E.disp.nombre = v.slice(0, 40);
      LS.guardar('mc_dispositivo', E.disp);
      aviso('Nombre guardado ✓', 'ok');
    },
    'usar-obra': function (el) {
      E.activa = el.dataset.id;
      LS.guardar('mc_activa', E.activa);
      cargarObra();
      E.fecha = L.hoyISO();
      irPestana('hoy');
      programarSync(800);
    },
    'otra-obra': function () { ir('vincular'); },
    'quitar-obra': function () {
      const o = obra();
      if (!o) return;
      const n = pendientes();
      if (!confirm((n ? '¡Atención! Hay ' + n + ' registros SIN ENVIAR que se perderán.\n\n' : '') +
                   '¿Quitar «' + o.nombre + '» de este celular? (Lo que ya está en el Sheet no se borra.)')) return;
      ['partidas', 'registros', 'notas', 'servidor', 'recientes', 'ubicaciones', 'sync'].forEach(function (x) { LS.borrar(k(x)); });
      E.obras = E.obras.filter(function (x) { return x.id !== o.id; });
      LS.guardar('mc_obras', E.obras);
      E.activa = E.obras.length ? E.obras[0].id : null;
      LS.guardar('mc_activa', E.activa);
      if (E.activa) cargarObra();
      irPestana(E.activa ? 'hoy' : 'vincular');
    },
    instalar: async function () {
      if (!E.instalar) return;
      E.instalar.prompt();
      try { await E.instalar.userChoice; } catch (e) { /* nada */ }
      E.instalar = null;
      render();
    },
  };

  document.addEventListener('click', function (e) {
    const el = e.target.closest('[data-accion]');
    if (!el) return;
    const fn = ACC[el.dataset.accion];
    if (!fn) return;
    e.preventDefault();
    fn(el, e);
  });

  document.addEventListener('input', function (e) {
    const el = e.target;
    if (E.form && el.dataset.campo && E.vista === 'form') {
      const i = el.dataset.linea;
      if (i !== undefined) E.form.lineas[Number(i)][el.dataset.campo] = el.value;
      else E.form[el.dataset.campo] = el.value;
      E.form.sucio = true;
      if (el.dataset.campo !== 'ubicacion' && el.dataset.campo !== 'obs') refrescarTotal();
    }
    if (E.nota && el.dataset.campoNota && E.vista === 'nota') {
      E.nota[el.dataset.campoNota] = el.value;
      E.nota.sucio = true;
    }
  });
  document.addEventListener('change', function (e) {
    const el = e.target;
    if (E.nota && el.dataset.campoNota && E.vista === 'nota') E.nota[el.dataset.campoNota] = el.value;
    if (E.form && el.dataset.campo === 'fecha' && E.vista === 'form') {
      E.form.fecha = el.value;
      refrescarTotal();
    }
  });

  // ───────────────────────── arranque ─────────────────────────
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    E.instalar = e;
    if (E.vista === 'hoy' || E.vista === 'mas') render();
  });
  window.addEventListener('online', function () { programarSync(600); });
  window.addEventListener('offline', function () { pintarEstado(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      E.oculto = { hora: Date.now(), eraHoy: E.fecha === L.hoyISO() };
      return;
    }
    if (document.visibilityState === 'visible' && obra()) {
      // Vuelve a «hoy» solo si estaba en hoy y cambió el día, o si la app estuvo cerrada más de 2 horas
      const o = E.oculto;
      const volverAHoy = o && E.fecha !== L.hoyISO() && (o.eraHoy || Date.now() - o.hora > 2 * 3600 * 1000);
      if (volverAHoy && (E.vista === 'hoy' || E.vista === 'resumen') && !escribiendo()) {
        E.fecha = L.hoyISO();
        render();
      }
      programarSync(800);
    }
  });
  setInterval(function () {
    if (obra() && pendientes() && document.visibilityState === 'visible') sincronizar(false);
  }, 60000);

  if ('serviceWorker' in navigator) {
    // Si llega una versión nueva de la app, se recarga sola para usarla (salvo que esté escribiendo un metrado)
    const habiaVersion = !!navigator.serviceWorker.controller;
    let recargando = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!habiaVersion || recargando) return;
      const ocupado = (E.vista === 'form' && E.form && E.form.sucio) || (E.vista === 'nota' && E.nota && E.nota.sucio);
      if (ocupado) {
        aviso('Hay una versión nueva de la app: se aplicará al volver a abrirla.', 'alerta');
        return;
      }
      recargando = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      E.sw = reg;
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(function () { /* nada */ });
      });
    }).catch(function () { /* sin modo sin conexión */ });
  }
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(function () { /* nada */ });
  }

  if (E.activa && obra()) cargarObra();
  else if (E.obras.length) {
    E.activa = E.obras[0].id;
    cargarObra();
  }
  history.replaceState({ vista: 'hoy' }, '');
  if (location.hash.indexOf('vincular=') >= 0) {
    const h = location.hash;
    history.replaceState({ vista: 'hoy' }, '', location.pathname + location.search);
    render();
    vincular(h);
  } else {
    render();
    if (obra()) {
      if (!E.partidas && navigator.onLine) actualizarPartidas(false).then(render);
      programarSync(1000);
    }
  }
})();
