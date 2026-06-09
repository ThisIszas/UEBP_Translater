/* ============================================================================
 * BlueprintExporter -> JS / TS / C++ translator (core)
 *
 * Input  : the text format produced by the BlueprintExporter UE plugin
 *          (=== Blueprint ===, === Variables ===, --- Graph --- with
 *           [Title] (NodeId) nodes, -> / <- pins, === Execution Flow ===).
 * Output : readable, human-understandable code in JS / TS / C++.
 *
 * Goal is *legibility of the logic*, not a runnable compile. Uncommon nodes
 * degrade gracefully to commented calls instead of failing.
 *
 * Runs both in the browser (attaches window.BPTranslator) and in Node
 * (module.exports + a small CLI when invoked directly).
 * ========================================================================== */
(function (root) {
  'use strict';

  /* --------------------------------------------------------------------------
   * 1. Node-id alias table
   *    Headers use a short id   :  (CallFunc_4)
   *    Connections use full id  :  K2Node_CallFunction_4.Pin
   *    We need to translate between them.
   * ------------------------------------------------------------------------ */
  const FULL_TO_SHORT = {
    K2Node_CallFunction: 'CallFunc',
    K2Node_CallArrayFunction: 'CallArrFunc',
    K2Node_VariableGet: 'VarGet',
    K2Node_VariableSet: 'VarSet',
    K2Node_CustomEvent: 'CustEvent',
    K2Node_Event: 'Event',
    K2Node_IfThenElse: 'ITE',
    K2Node_MacroInstance: 'Macro',
    K2Node_DynamicCast: 'Cast',
    K2Node_SwitchEnum: 'Switch',
    K2Node_SwitchString: 'SwitchStr',
    K2Node_SwitchName: 'SwitchName',
    K2Node_SwitchInteger: 'SwitchInt',
    K2Node_FunctionEntry: 'FuncEntry',
    K2Node_FunctionResult: 'FuncResult',
    K2Node_MakeStruct: 'MakeStruct',
    K2Node_BreakStruct: 'BreakStruct',
    K2Node_MakeArray: 'MakeArray',
    K2Node_GetArrayItem: 'GetArrayItem',
    K2Node_PromotableOperator: 'Op',
    K2Node_CommutativeAssociativeBinaryOperator: 'Op',
    K2Node_SpawnActorFromClass: 'SpawnActorFromClass',
    K2Node_CreateWidget: 'CreateWidget',
    K2Node_AddDelegate: 'AddDelegate',
    K2Node_CallDelegate: 'CallDelegate',
    K2Node_CastByteToEnum: 'CastByteToEnum',
    K2Node_Knot: 'Knot',
    K2Node_Self: 'Self',
    K2Node_Timeline: 'Timeline',
    K2Node_Select: 'Select',
    K2Node_ExecutionSequence: 'Seq',
    K2Node_EnumLiteral: 'EnumLiteral',
  };
  const SHORT_TO_FULL = {};
  Object.keys(FULL_TO_SHORT).forEach(function (full) {
    SHORT_TO_FULL[FULL_TO_SHORT[full]] = full;
  });

  function splitId(id) {
    // "CallFunc_4" -> { prefix:"CallFunc", index:"4" }
    const m = /^(.*?)_(\d+)$/.exec(id);
    if (!m) return { prefix: id, index: '' };
    return { prefix: m[1], index: m[2] };
  }

  // Full connection id ("K2Node_CallFunction_4") -> short id ("CallFunc_4")
  function fullToShort(fullId) {
    const m = /^(K2Node_[A-Za-z]+)_(\d+)$/.exec(fullId);
    if (m && FULL_TO_SHORT[m[1]]) return FULL_TO_SHORT[m[1]] + '_' + m[2];
    // Best effort: strip K2Node_ prefix.
    return fullId.replace(/^K2Node_/, '');
  }

  /* --------------------------------------------------------------------------
   * 2. Parser
   * ------------------------------------------------------------------------ */

  function parse(text) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');

    const bp = {
      name: 'Blueprint',
      parent: 'Object',
      variables: [],
      graphs: [],
    };

    let curGraph = null;
    let curNode = null;
    let section = null; // 'vars' | 'graph' | 'flow'

    function startGraph(name, isFunction) {
      curGraph = {
        name: name,
        isFunction: isFunction,
        nodes: [],
        byShort: {},   // shortId -> node
        flow: [],
      };
      bp.graphs.push(curGraph);
      curNode = null;
      section = 'graph';
    }

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) continue;

      let m;

      // Blueprint header
      if ((m = /^===\s*Blueprint:\s*(.+?)\s*\(Parent:\s*(.+?)\)\s*===/.exec(line))) {
        bp.name = m[1].trim();
        bp.parent = m[2].trim();
        continue;
      }
      if (/^===\s*Variables\s*===/.test(line)) { section = 'vars'; curNode = null; continue; }
      if (/^===\s*Execution Flow\s*===/.test(line)) { section = 'flow'; curNode = null; continue; }

      // Graph header:  --- Graph: NAME (Function) ---   or   --- Graph: NAME ---
      if ((m = /^---\s*Graph:\s*(.+?)\s*---/.exec(line))) {
        let gname = m[1].trim();
        let isFn = false;
        const fm = /^(.*?)\s*\(Function\)\s*$/.exec(gname);
        if (fm) { gname = fm[1].trim(); isFn = true; }
        startGraph(gname, isFn);
        continue;
      }

      // Variables
      if (section === 'vars') {
        // "  name : Type" optionally "= default"
        const vm = /^\s*(.+?)\s*:\s*(.+?)\s*$/.exec(line);
        if (vm) {
          let vtype = vm[2];
          let vdef = null;
          const dm = /^(.*?)\s*=\s*(.+)$/.exec(vtype);
          if (dm) { vtype = dm[1].trim(); vdef = dm[2].trim(); }
          bp.variables.push({ name: vm[1].trim(), type: vtype.trim(), def: vdef });
        }
        continue;
      }

      // Execution flow lines (kept for the optional summary view)
      if (section === 'flow') {
        const fm = /^\s*(.+?)\s*(?:\[(.+?)\]\s*)?-->\s*(.+?)\s*$/.exec(line);
        if (fm && curGraph) curGraph.flow.push({ from: fm[1].trim(), label: fm[2] || null, to: fm[3].trim() });
        continue;
      }

      if (section !== 'graph' || !curGraph) continue;

      // Node header:  [Title] (NodeId)
      if ((m = /^\[(.+)\]\s*\(([^)]+)\)\s*$/.exec(line))) {
        const shortId = m[2].trim();
        curNode = {
          title: m[1].trim(),
          id: shortId,
          kind: splitId(shortId).prefix,
          index: splitId(shortId).index,
          override: false,
          pins: [],
          inByName: {},
          outByName: {},
          outVars: {},   // pinName -> emitted temp/var name
          emitted: false,
        };
        curGraph.nodes.push(curNode);
        curGraph.byShort[shortId] = curNode;
        continue;
      }

      if (!curNode) continue;

      // Override flag
      if (/^\s*\(Override\)\s*$/.test(line)) { curNode.override = true; continue; }

      // Pin lines start with the arrow glyphs.
      const trimmed = line.replace(/^\s+/, '');
      if (trimmed[0] === '→' || trimmed[0] === '←') {
        const dir = trimmed[0] === '→' ? 'out' : 'in';
        let body = trimmed.slice(1).trim();

        // Split off connections at the first " -> "
        let connPart = null;
        const ci = body.indexOf(' -> ');
        if (ci >= 0) {
          connPart = body.slice(ci + 4).trim();
          body = body.slice(0, ci).trim();
        }

        // Split off a literal value at " = "
        let value = null;
        const vi = body.indexOf(' = ');
        if (vi >= 0) {
          value = body.slice(vi + 3).trim();
          body = body.slice(0, vi).trim();
        }

        // Extract a trailing (type) annotation
        let type = null;
        const tm = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(body);
        if (tm) { type = tm[2].trim(); body = tm[1].trim(); }

        const pinName = body.trim();

        // Parse connection targets: "Node.Pin, Node.Pin"
        const conns = [];
        if (connPart) {
          connPart.split(/,\s+(?=K2Node_)/).forEach(function (t) {
            t = t.trim();
            if (!t) return;
            const dot = t.indexOf('.');
            if (dot < 0) { conns.push({ node: fullToShort(t), pin: '' }); return; }
            const nodeFull = t.slice(0, dot);
            const pin = t.slice(dot + 1).trim();
            conns.push({ node: fullToShort(nodeFull), pin: pin });
          });
        }

        const pin = {
          dir: dir,
          name: pinName,
          type: type,
          value: value,
          isExec: type === 'exec' || pinName === 'then' || pinName === 'execute',
          conns: conns,
        };
        curNode.pins.push(pin);
        if (dir === 'in') curNode.inByName[pinName] = pin;
        else curNode.outByName[pinName] = pin;
        continue;
      }
    }

    return bp;
  }

  /* --------------------------------------------------------------------------
   * 3. Naming helpers
   * ------------------------------------------------------------------------ */

  function camel(s) {
    if (s == null) return '_';
    // Split on anything that is not a letter / number / underscore (handles
    // spaces, parentheses and other punctuation, while keeping CJK letters).
    var tokens;
    try { tokens = String(s).split(/[^\p{L}\p{N}_]+/u).filter(Boolean); }
    catch (e) { tokens = String(s).split(/[^A-Za-z0-9_]+/).filter(Boolean); }
    if (!tokens.length) return '_';
    return tokens
      .map(function (t, i) {
        if (i === 0) return t.charAt(0).toLowerCase() + t.slice(1);
        return t.charAt(0).toUpperCase() + t.slice(1);
      })
      .join('');
  }

  function pascal(s) {
    const c = camel(s);
    return c.charAt(0).toUpperCase() + c.slice(1);
  }

  /* --------------------------------------------------------------------------
   * 4. Expression / statement IR builders
   * ------------------------------------------------------------------------ */
  const E = {
    lit: function (v, type) { return { t: 'lit', v: v, type: type }; },
    id: function (n) { return { t: 'id', n: n }; },
    thisField: function (n) { return { t: 'field', n: n }; },
    member: function (o, n) { return { t: 'member', o: o, n: n }; },
    index: function (o, i) { return { t: 'index', o: o, i: i }; },
    call: function (target, ns, fn, args) { return { t: 'call', target: target || null, ns: ns || null, fn: fn, args: args || [] }; },
    bin: function (op, a, b) { return { t: 'bin', op: op, a: a, b: b }; },
    un: function (op, e) { return { t: 'un', op: op, e: e }; },
    cast: function (type, e) { return { t: 'cast', type: type, e: e }; },
    struct: function (type, fields) { return { t: 'struct', type: type, fields: fields }; },
    arr: function (items) { return { t: 'arr', items: items }; },
    raw: function (s) { return { t: 'raw', s: s }; },
  };

  /* --------------------------------------------------------------------------
   * 5. Code generator
   * ------------------------------------------------------------------------ */

  function generateIR(bp) {
    // Build a class model: fields + methods (each method has a body of statements).
    const model = {
      name: bp.name,
      parent: bp.parent,
      fields: bp.variables.slice(),
      methods: [],
    };

    bp.graphs.forEach(function (g) {
      const ctx = new GraphContext(g);
      if (g.isFunction) {
        const entry = g.nodes.find(function (n) { return n.kind === 'FuncEntry'; });
        const result = g.nodes.find(function (n) { return n.kind === 'FuncResult'; });
        const params = entry ? ctx.entryParams(entry) : [];
        ctx.bindEntryParams(entry);
        const body = entry ? ctx.emitFrom(ctx.execTarget(entry, 'then'), []) : [];
        const returns = result ? ctx.resultReturns(result, body) : [];
        model.methods.push({
          name: camel(g.name),
          graph: g.name,
          kind: 'function',
          params: params,
          returns: returns,
          body: body,
        });
      } else {
        // Event graph: one method per Event / CustomEvent entry.
        const entries = g.nodes.filter(function (n) { return n.kind === 'CustEvent' || n.kind === 'Event'; });
        entries.forEach(function (entry) {
          const params = ctx.entryParams(entry);
          ctx.bindEntryParams(entry);
          const body = ctx.emitFrom(ctx.execTarget(entry, 'then'), []);
          model.methods.push({
            name: camel(entry.title),
            graph: g.name,
            kind: entry.kind === 'Event' ? 'event' : 'customEvent',
            isOverride: entry.override,
            params: params,
            returns: [],
            body: body,
          });
        });
      }
    });

    return model;
  }

  /* ---- per-graph traversal context ---- */
  function GraphContext(g) {
    this.g = g;
    this.nameCounts = {};
    // Knot (reroute) nodes have no headers in the export; recover the source
    // that feeds each knot's InputPin so data flowing through it can resolve.
    this.knotSrc = {};
    const self = this;
    g.nodes.forEach(function (n) {
      n.pins.forEach(function (p) {
        if (p.dir !== 'out') return;
        p.conns.forEach(function (c) {
          if (isKnot(c.node) && c.pin === 'InputPin') self.knotSrc[c.node] = { node: n.id, pin: p.name };
        });
      });
    });
  }

  function isKnot(id) { return /^Knot_\d+$/.test(id); }

  GraphContext.prototype.node = function (shortId) {
    return this.g.byShort[shortId] || null;
  };

  // Resolve a connection {node, pin} to an expression, transparently following
  // header-less knot reroutes (consumer reads Knot.OutputPin -> knot's source).
  GraphContext.prototype.resolveConn = function (c) {
    const src = this.node(c.node);
    if (src) return this.evalOutput(src, c.pin);
    if (isKnot(c.node)) {
      const k = this.knotSrc[c.node];
      if (k) { const kn = this.node(k.node); if (kn) return this.evalOutput(kn, k.pin); }
    }
    return E.raw('/*?*/ ' + camel(c.pin));
  };

  GraphContext.prototype.uniq = function (base) {
    base = base || 'tmp';
    if (!this.nameCounts[base]) { this.nameCounts[base] = 1; return base; }
    this.nameCounts[base]++;
    return base + this.nameCounts[base];
  };

  // Data output pins of an entry node become its parameters.
  GraphContext.prototype.entryParams = function (entry) {
    if (!entry) return [];
    return entry.pins
      .filter(function (p) { return p.dir === 'out' && !p.isExec && p.name !== 'Output Delegate'; })
      .map(function (p) { return { name: camel(p.name), type: p.type || 'auto', raw: p.name }; });
  };

  GraphContext.prototype.bindEntryParams = function (entry) {
    if (!entry) return;
    const self = this;
    entry.pins.forEach(function (p) {
      if (p.dir === 'out' && !p.isExec && p.name !== 'Output Delegate') {
        entry.outVars[p.name] = camel(p.name);
      }
    });
    entry.emitted = true;
    self.bound = true;
  };

  GraphContext.prototype.resultReturns = function (result, body) {
    const self = this;
    const rets = result.pins
      .filter(function (p) { return p.dir === 'in' && !p.isExec; })
      .map(function (p) { return { name: camel(p.name), expr: self.resolveInput(result, p.name) }; });
    if (rets.length) {
      body.push({ t: 'return', rets: rets });
    }
    return rets;
  };

  // Find the exec target node id reachable from a named output exec pin.
  GraphContext.prototype.execTarget = function (node, pinName) {
    if (!node) return null;
    const pin = node.outByName[pinName];
    if (!pin || !pin.conns.length) return null;
    return pin.conns[0].node;
  };

  GraphContext.prototype.outExecPins = function (node) {
    return node.pins.filter(function (p) { return p.dir === 'out' && p.isExec; });
  };

  /* ---- resolve a node input pin to an expression ---- */
  GraphContext.prototype.resolveInput = function (node, pinName) {
    const pin = node.inByName[pinName];
    if (!pin) return null;
    if (pin.conns.length) return this.resolveConn(pin.conns[0]);
    if (pin.value != null) return this.literal(pin.value, pin.type);
    return null;
  };

  // A split struct component pin: "New Location X" / "...Y" / "...Z" / RGBA,
  // or "New Rotation X (Roll)" where the axis sits in the type slot.
  function componentOf(pin) {
    let m;
    if (pin.type && /^(Roll|Pitch|Yaw)$/i.test(pin.type)) {
      const base = pin.name.replace(/\s*[XYZ]$/, '').trim();
      if (base) return { base: base, comp: pin.type.toLowerCase() };
    }
    if ((m = /^(.+?) ([XYZW])$/.exec(pin.name))) return { base: m[1].trim(), comp: m[2].toLowerCase() };
    if ((m = /^(.+?) ([RGBA])$/.exec(pin.name))) return { base: m[1].trim(), comp: m[2].toLowerCase() };
    return null;
  }
  const FIELD_ORDER = ['x', 'y', 'z', 'w', 'r', 'g', 'b', 'a', 'pitch', 'yaw', 'roll'];

  // Ordered input arguments, folding split struct component pins into one
  // {x,y,z}-style struct on their base pin. Returns [{name, expr}].
  GraphContext.prototype.collectInputs = function (node, exclude) {
    exclude = exclude || {};
    const self = this;
    const baseSet = {};
    node.pins.forEach(function (p) {
      if (p.dir === 'in' && !p.isExec) { const c = componentOf(p); if (c) baseSet[c.base] = true; }
    });
    const order = [], structs = {};
    node.pins.forEach(function (p) {
      if (p.dir !== 'in' || p.isExec) return;
      if (p.name === 'Target' || p.name === '目标' || exclude[p.name]) return;
      const c = componentOf(p);
      if (c) {
        if (!structs[c.base]) { structs[c.base] = {}; order.push({ base: c.base }); }
        structs[c.base][c.comp] = self.resolveInput(node, p.name);
        return;
      }
      if (baseSet[p.name]) return; // base pin itself, represented by its components
      order.push({ name: p.name });
    });
    return order.map(function (o) {
      if (o.base != null) {
        const comps = structs[o.base];
        const keys = Object.keys(comps).sort(function (a, b) { return FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b); });
        return { name: o.base, expr: E.struct(null, keys.map(function (k) { return { name: k, e: comps[k] }; })) };
      }
      return { name: o.name, expr: self.resolveInput(node, o.name) };
    });
  };

  GraphContext.prototype.argList = function (node) {
    return this.collectInputs(node)
      .map(function (x) { return x.expr; })
      .filter(function (x) { return x != null; });
  };

  GraphContext.prototype.targetExpr = function (node) {
    const pin = node.inByName['Target'] || node.inByName['目标'];
    if (!pin) return null;
    if (pin.type === 'self') return E.raw('this');
    if (pin.conns.length) return this.resolveConn(pin.conns[0]);
    if (pin.value != null) return this.literal(pin.value, pin.type);
    return E.raw('this');
  };

  /* ---- evaluate a node OUTPUT pin to an expression (pure inlining) ---- */
  GraphContext.prototype.evalOutput = function (node, pinName) {
    const self = this;
    // Already produced as a statement temp?
    if (node.outVars[pinName]) {
      const nm = node.outVars[pinName];
      return typeof nm === 'object' ? nm : E.id(nm);
    }
    switch (node.kind) {
      case 'Knot': {
        const r = this.resolveInput(node, 'InputPin');
        return r || E.raw('null');
      }
      case 'VarGet': {
        const varName = this.varNameFromTitle(node.title);
        const tgt = this.targetExpr(node);
        let base = (tgt && !(tgt.t === 'raw' && tgt.s === 'this')) ? E.member(tgt, varName) : E.thisField(varName);
        // Reading a split struct component output pin -> base.x / base.y / ...
        const outPin = node.outByName[pinName];
        const c = outPin ? componentOf(outPin) : null;
        if (c) return E.member(base, c.comp);
        return base;
      }
      case 'Self':
        return E.raw('this');
      case 'Op':
        return this.emitOp(node);
      case 'GetArrayItem': {
        const arr = this.resolveInput(node, 'Array');
        const idx = this.resolveInput(node, 'Dimension 1') || this.resolveInput(node, 'Index');
        return E.index(arr, idx);
      }
      case 'CastByteToEnum': {
        const b = this.resolveInput(node, 'Byte');
        return E.cast(pinTypeOfOut(node, pinName) || 'Enum', b);
      }
      case 'MakeStruct':
        return this.makeStructExpr(node);
      case 'MakeArray':
        return E.arr(this.argList(node));
      default: {
        if (/(^|::)Make[A-Z]/.test(node.title)) return this.makeStructExpr(node);
        // Pure CallFunction / GetPlayerController / etc. used inline.
        if (node.kind === 'CallFunc' || node.kind === 'CallArrFunc') {
          return this.buildCall(node);
        }
        // Fallback: reference a freshly-named placeholder.
        return E.raw(camel(pinName || node.title));
      }
    }
  };

  // Operator nodes now carry their symbol in the title ("Op: +", "Op: ==",
  // "Op: AND", "Op: NOT", "Op: min", ...). See README §5.10 GetOperatorSymbol.
  // We map that symbol straight to code — no more guessing, no /*?*/ markers.
  //
  //   infix words : AND -> &&, OR -> ||, XOR -> ^
  //   unary       : NOT -> !expr
  //   negated     : NAND -> !(a && b), NOR -> !(a || b)
  //   call-style  : min/max -> min(a, b) / max(a, b)
  //   everything else (+ - * / % > >= < <= == != & | ^) is already infix.
  GraphContext.prototype.opSymbol = function (node) {
    const m = /^Op:\s*(.+)$/.exec(node.title);
    return m ? m[1].trim() : null;
  };

  GraphContext.prototype.emitOp = function (node) {
    const self = this;
    const sym = this.opSymbol(node) || '+';
    const operands = node.pins
      .filter(function (p) { return p.dir === 'in' && !p.isExec && p.name !== 'Target' && p.name !== '目标'; })
      .map(function (p) { return self.resolveInput(node, p.name) || E.lit(0, 'num'); });

    if (sym === 'NOT') return E.un('!', operands[0] || E.raw('/*op*/'));
    if (!operands.length) return E.raw('/*op*/');
    if (operands.length === 1) return operands[0];
    if (sym === 'min' || sym === 'max') return E.call(null, null, sym, operands);

    const WORD = { AND: '&&', OR: '||', XOR: '^', NAND: '&&', NOR: '||' };
    const op = WORD.hasOwnProperty(sym) ? WORD[sym] : sym;
    let ex = operands[0];
    for (let i = 1; i < operands.length; i++) ex = E.bin(op, ex, operands[i]);
    if (sym === 'NAND' || sym === 'NOR') ex = E.un('!', ex);
    return ex;
  };

  GraphContext.prototype.makeStructExpr = function (node) {
    const self = this;
    const m = /Make(Vector2D|Vector4|Vector|Rotator|Transform|LinearColor|Quat|Color)/.exec(node.title);
    const type = m ? m[1] : null;
    const fields = node.pins
      .filter(function (p) { return p.dir === 'in' && !p.isExec && p.name !== 'Target' && p.name !== '目标'; })
      .map(function (p) { return { name: camel(p.name), e: self.resolveInput(node, p.name) }; });
    return E.struct(type, fields);
  };

  GraphContext.prototype.varNameFromTitle = function (title) {
    // "Get: webui" / "Set: nowKuWeiIndex"
    const m = /^(?:Get|Set):\s*(.+)$/.exec(title);
    return camel(m ? m[1] : title);
  };

  GraphContext.prototype.title2fn = function (title) {
    // "Namespace::Func" -> {ns, fn}; "Func" -> {ns:null, fn}
    const m = /^(.+?)::(.+)$/.exec(title);
    if (m) return { ns: m[1], fn: m[2] };
    return { ns: null, fn: title };
  };

  // KismetMath/StringLibrary function names that are really operators. Same mapping
  // the plugin's GetOperatorSymbol uses (README §5.10), keyed by the token before the
  // first "_" (so "Percent_IntInt" -> "Percent", "EqualEqual_StrStr" -> "==").
  // Conversions (Conv_*) and other helpers keep their token out of the table, so
  // they stay as normal calls.
  const KISMET_OP_LIBS = { KismetMathLibrary: 1, KismetStringLibrary: 1 };
  const KISMET_BIN = {
    Add: '+', Concat: '+', Subtract: '-', Multiply: '*', Divide: '/', Percent: '%',
    Greater: '>', GreaterEqual: '>=', Less: '<', LessEqual: '<=',
    EqualEqual: '==', NotEqual: '!=',
    BooleanAND: '&&', BooleanOR: '||', BooleanXOR: '^',
  };

  // If a CallFunction is one of those operator functions, return an operator
  // expression instead of a call; otherwise null (caller renders a normal call).
  GraphContext.prototype.kismetOp = function (parts, node) {
    if (!KISMET_OP_LIBS[parts.ns]) return null;
    const self = this;
    const token = (parts.fn || '').split('_')[0];
    const operands = node.pins
      .filter(function (p) { return p.dir === 'in' && !p.isExec && p.name !== 'Target' && p.name !== '目标'; })
      .map(function (p) { return self.resolveInput(node, p.name); });
    if (token === 'Not' && operands.length === 1) return E.un('!', operands[0] || E.raw('/*op*/'));
    const sym = KISMET_BIN[token];
    if (!sym || operands.length < 2) return null;
    let ex = operands[0] || E.lit(0, 'num');
    for (let i = 1; i < operands.length; i++) ex = E.bin(sym, ex, operands[i] || E.lit(0, 'num'));
    return ex;
  };

  GraphContext.prototype.buildCall = function (node) {
    const parts = this.title2fn(node.title);
    // KismetMathLibrary operator-style calls (Percent_IntInt, Add_IntInt,
    // EqualEqual_*, Not_PreBool, …) read better as real operators: i % 2, a == b.
    const opEx = this.kismetOp(parts, node);
    if (opEx) return opEx;
    const target = this.targetExpr(node);
    const args = this.argList(node);
    // A static library call (Namespace::) ignores Target unless Target is meaningful.
    let ns = null, fnTarget = null;
    if (parts.ns) {
      ns = parts.ns;
      // Some library calls still take their subject via Target pin -> pass as first arg.
      if (target && !(target.t === 'raw' && target.s === 'this')) {
        return E.call(target, null, parts.fn, args);
      }
    } else {
      fnTarget = target;
    }
    return E.call(fnTarget, ns, parts.fn, args);
  };

  /* ---- literals / default values ---- */
  GraphContext.prototype.literal = function (value, type) {
    return parseUEValue(value, type);
  };
  GraphContext.literalStatic = function (value, type) {
    return parseUEValue(value, type);
  };

  // Split on top-level commas, respecting nested () and quotes.
  function splitTop(s) {
    const parts = [];
    let depth = 0, cur = '', inStr = false, q = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inStr) { cur += c; if (c === q) inStr = false; continue; }
      if (c === '"' || c === "'") { inStr = true; q = c; cur += c; continue; }
      if (c === '(') { depth++; cur += c; continue; }
      if (c === ')') { depth--; cur += c; continue; }
      if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim() !== '') parts.push(cur);
    return parts.map(function (x) { return x.trim(); });
  }

  // Known struct field orders, so a bare numeric list of the right length
  // (e.g. a Vector written "1,1,1") becomes {x,y,z} instead of an array.
  const STRUCT_FIELDS = {
    Vector: ['x', 'y', 'z'], Vector2D: ['x', 'y'], Vector4: ['x', 'y', 'z', 'w'],
    Rotator: ['pitch', 'yaw', 'roll'], LinearColor: ['r', 'g', 'b', 'a'],
    Color: ['r', 'g', 'b', 'a'], Quat: ['x', 'y', 'z', 'w'],
  };

  // Turn a parsed list of value-parts into a struct (if the type has a known
  // field layout matching the count) or otherwise an array.
  function listToExpr(parts, type) {
    const key = type && String(type).replace(/^F/, '');
    const sf = key && STRUCT_FIELDS[key];
    if (sf && parts.length === sf.length) {
      return E.struct(type, sf.map(function (n, i) { return { name: n, e: parseUEValue(parts[i], null) }; }));
    }
    return E.arr(parts.map(function (p) { return parseUEValue(p, typeInner(type)); }));
  }

  // Parse a UE-exported value string into an expression IR.
  //   "(X=1,Y=2,Z=3)"        -> struct {x,y,z}
  //   "((X=..),(X=..))"      -> array of structs
  //   "(780.0,340.0)"        -> array of numbers
  //   "(\"a\",\"b\")"        -> array of strings
  //   "1.0,1.0,1.0" + Vector -> struct {x,y,z}
  //   "100" / "true" / "Hi"  -> scalar literal
  function parseUEValue(value, type) {
    if (value == null) return null;
    const v = String(value).trim();
    if (v === '') return null;

    if (v[0] === '(' && v[v.length - 1] === ')') {
      const inner = v.slice(1, -1).trim();
      if (inner === '') return E.arr([]);
      const parts = splitTop(inner);
      const isStruct = parts.length > 0 && parts.every(function (p) { return /^[A-Za-z_][\w ]*\s*=/.test(p); });
      if (isStruct) {
        const fields = parts.map(function (p) {
          const eq = p.indexOf('=');
          return { name: camel(p.slice(0, eq).trim()), e: parseUEValue(p.slice(eq + 1).trim(), null) };
        });
        return E.struct(type, fields);
      }
      return listToExpr(parts, type);
    }

    // Bare comma list (no surrounding parens), e.g. "1.0,1.0,1.0"
    if (v.indexOf(',') >= 0) {
      const parts = splitTop(v);
      if (parts.length > 1) return listToExpr(parts, type);
    }

    if (/^(true|false)$/i.test(v)) return E.lit(v.toLowerCase() === 'true', 'bool');
    if (/^-?\d+(\.\d+)?$/.test(v)) return E.lit(v.indexOf('.') >= 0 ? parseFloat(v) : parseInt(v, 10), 'num');
    if (/^".*"$/.test(v)) return E.lit(v.slice(1, -1), 'string');
    return E.lit(v, 'string');
  }

  // Default value expression for a class field (used by JS/TS field init).
  function defaultExpr(v) {
    if (v.def == null) {
      const t = v.type || '';
      if (/^Array</.test(t)) return E.arr([]);
      if (/^(int|integer|double|float|byte)/.test(t)) return E.lit(0, 'num');
      if (/^(bool|boolean)/.test(t)) return E.lit(false, 'bool');
      if (/^(string|name|text)/.test(t)) return E.lit('', 'string');
      return null;
    }
    return parseUEValue(v.def, v.type);
  }

  function pinTypeOfOut(node, pinName) {
    const p = node.outByName[pinName];
    return p ? p.type : null;
  }

  /* ---- emit a chain of exec statements starting at a node id ---- */
  GraphContext.prototype.emitFrom = function (startId) {
    const out = [];
    this.emitExec(startId, new Set(), out);
    return out;
  };

  GraphContext.prototype.emitExec = function (nodeId, visited, out) {
    if (!nodeId) return;
    const node = this.node(nodeId);
    if (!node) {
      if (!visited.has(nodeId)) {
        visited.add(nodeId);
        out.push({ t: 'comment', s: isKnot(nodeId)
          ? '(reroute ' + nodeId + ') 后续执行节点未在导出中记录'
          : 'unresolved node ' + nodeId });
      }
      return;
    }
    if (visited.has(nodeId)) {
      out.push({ t: 'comment', s: '→ continues at ' + this.label(node) + ' (already shown)' });
      return;
    }
    visited.add(nodeId);

    switch (node.kind) {
      case 'ITE':                 return this.emitBranch(node, visited, out);
      case 'Switch':
      case 'SwitchStr':
      case 'SwitchName':
      case 'SwitchInt':           return this.emitSwitch(node, visited, out);
      case 'Macro':               return this.emitMacro(node, visited, out);
      case 'Cast':                return this.emitCast(node, visited, out);
      case 'VarSet':              return this.emitVarSet(node, visited, out);
      case 'AddDelegate':         return this.emitAddDelegate(node, visited, out);
      case 'SpawnActorFromClass': return this.emitSpawn(node, visited, out);
      case 'CreateWidget':        return this.emitCreateWidget(node, visited, out);
      case 'Seq':                 return this.emitSequence(node, visited, out);
      case 'FuncResult':          return; // handled separately
      default:                    return this.emitCallStmt(node, visited, out);
    }
  };

  GraphContext.prototype.label = function (node) {
    return node.title + ' (' + node.id + ')';
  };

  GraphContext.prototype.next = function (node, visited, out, pinName) {
    this.emitExec(this.execTarget(node, pinName || 'then'), visited, out);
  };

  GraphContext.prototype.emitBranch = function (node, visited, out) {
    const cond = this.resolveInput(node, 'Condition');
    const thenB = []; this.emitExec(this.execTarget(node, 'True'), visited, thenB);
    const elseB = []; this.emitExec(this.execTarget(node, 'False'), visited, elseB);
    out.push({ t: 'if', cond: cond, then: thenB, else: elseB });
  };

  GraphContext.prototype.emitSwitch = function (node, visited, out) {
    const sel = this.resolveInput(node, 'Selection');
    const cases = [];
    let def = null;
    const self = this;
    this.outExecPins(node).forEach(function (p) {
      const body = [];
      self.emitExec(p.conns.length ? p.conns[0].node : null, visited, body);
      if (/^default$/i.test(p.name)) def = body;
      else cases.push({ label: p.name, body: body });
    });
    out.push({ t: 'switch', sel: sel, cases: cases, def: def });
  };

  GraphContext.prototype.emitMacro = function (node, visited, out) {
    const title = node.title.replace(/^Macro:\s*/, '');
    if (/ForEachLoop/i.test(title)) {
      const arr = this.resolveInput(node, 'Array');
      const elemPin = node.outByName['Array Element'];
      const elemName = this.uniq(camel(singular(typeInner(elemPin && elemPin.type)) || 'element'));
      if (elemPin) node.outVars['Array Element'] = elemName;
      const idxPin = node.outByName['Array Index'];
      if (idxPin) node.outVars['Array Index'] = E.id('index');
      const body = []; this.emitExec(this.execTarget(node, 'Loop Body'), visited, body);
      out.push({ t: 'foreach', elem: elemName, arr: arr, body: body });
      this.emitExec(this.execTarget(node, 'Completed'), visited, out);
      return;
    }
    if (/ForLoop/i.test(title)) {
      const first = this.resolveInput(node, 'First Index') || E.lit(0, 'num');
      const last = this.resolveInput(node, 'Last Index');
      const idxName = this.uniq('i');
      if (node.outByName['Index']) node.outVars['Index'] = idxName;
      const body = []; this.emitExec(this.execTarget(node, 'Loop Body'), visited, body);
      out.push({ t: 'forrange', idx: idxName, first: first, last: last, body: body });
      this.emitExec(this.execTarget(node, 'Completed'), visited, out);
      return;
    }
    if (/DoOnce/i.test(title)) {
      out.push({ t: 'comment', s: 'DoOnce (runs only the first time)' });
      this.emitExec(this.execTarget(node, 'Completed'), visited, out);
      return;
    }
    if (/Gate|FlipFlop|MultiGate|WhileLoop/i.test(title)) {
      out.push({ t: 'comment', s: 'Macro: ' + title });
    }
    // Generic macro: continue through its first exec output.
    const outs = this.outExecPins(node);
    out.push({ t: 'comment', s: 'Macro: ' + title });
    if (outs.length) this.emitExec(outs[0].conns.length ? outs[0].conns[0].node : null, visited, out);
  };

  GraphContext.prototype.emitCast = function (node, visited, out) {
    const obj = this.resolveInput(node, 'Object');
    const toType = castTargetType(node);
    const asPin = node.pins.find(function (p) { return p.dir === 'out' && /^As /.test(p.name); });
    const asName = this.uniq(camel(asPin ? asPin.name.replace(/^As\s+/, '') : toType));
    if (asPin) node.outVars[asPin.name] = asName;
    out.push({ t: 'vardecl', name: asName, type: toType, e: E.cast(toType, obj) });
    const thenB = []; this.emitExec(this.execTarget(node, 'then'), visited, thenB);
    const failPin = node.outByName['Cast Failed'];
    const failB = []; if (failPin) this.emitExec(failPin.conns.length ? failPin.conns[0].node : null, visited, failB);
    out.push({ t: 'if', cond: E.id(asName), then: thenB, else: failB.length ? failB : null });
  };

  GraphContext.prototype.emitVarSet = function (node, visited, out) {
    const varName = this.varNameFromTitle(node.title);
    // The value (coalescing any split struct component pins into one struct).
    const inputs = this.collectInputs(node);
    const value = inputs.length ? inputs[0].expr : null;
    const tgt = this.targetExpr(node);
    let target;
    if (tgt && !(tgt.t === 'raw' && tgt.s === 'this')) target = E.member(tgt, varName);
    else target = E.thisField(varName);
    out.push({ t: 'assign', target: target, e: value });
    // Output_Get passes the value onward.
    const og = node.outByName['Output_Get'];
    if (og) node.outVars['Output_Get'] = target;
    this.next(node, visited, out, 'then');
  };

  GraphContext.prototype.emitAddDelegate = function (node, visited, out) {
    const tgt = this.resolveInput(node, 'Target');
    const evtPin = node.inByName['Event'];
    let handler = '/*event*/';
    if (evtPin && evtPin.conns.length) {
      const src = this.node(evtPin.conns[0].node);
      if (src) handler = camel(src.title);
    }
    out.push({ t: 'expr', e: E.call(tgt, null, 'Add', [E.thisField(handler)]), note: 'bind delegate' });
    this.next(node, visited, out, 'then');
  };

  GraphContext.prototype.emitSpawn = function (node, visited, out) {
    const cls = pinValueOrExpr(this, node, 'Class');
    const name = this.uniq(camel(classBase(cls) || 'spawned'));
    node.outVars['Return Value'] = name;
    out.push({ t: 'vardecl', name: name, type: classBase(cls) || 'Actor', e: E.call(null, null, 'SpawnActor', [E.raw(classBase(cls) || 'Actor')]) });
    this.next(node, visited, out, 'then');
  };

  GraphContext.prototype.emitCreateWidget = function (node, visited, out) {
    const cls = pinValueOrExpr(this, node, 'Class');
    const name = this.uniq(camel(classBase(cls) || 'widget'));
    node.outVars['Return Value'] = name;
    out.push({ t: 'vardecl', name: name, type: classBase(cls) || 'UserWidget', e: E.call(null, null, 'CreateWidget', [E.raw(classBase(cls) || 'UserWidget')]) });
    this.next(node, visited, out, 'then');
  };

  GraphContext.prototype.emitSequence = function (node, visited, out) {
    const self = this;
    this.outExecPins(node).forEach(function (p) {
      self.emitExec(p.conns.length ? p.conns[0].node : null, visited, out);
    });
  };

  GraphContext.prototype.emitCallStmt = function (node, visited, out) {
    const call = this.buildCall(node);
    // Does anything consume a Return Value?
    const retPin = node.pins.find(function (p) { return p.dir === 'out' && !p.isExec && p.conns.length; });
    if (retPin) {
      const nm = this.uniq(camel(retNameHint(node, retPin)));
      node.outVars[retPin.name] = nm;
      // Other output data pins (multi-return) reference the same temp by member.
      node.pins.forEach(function (p) {
        if (p.dir === 'out' && !p.isExec && p.name !== retPin.name && p.conns.length) {
          node.outVars[p.name] = E.member(E.id(nm), camel(p.name));
        }
      });
      out.push({ t: 'vardecl', name: nm, type: retPin.type || 'auto', e: call });
    } else {
      out.push({ t: 'expr', e: call });
    }
    this.next(node, visited, out, 'then');
  };

  /* ---- small helpers ---- */
  function pinValueOrExpr(ctx, node, pinName) {
    const pin = node.inByName[pinName];
    if (!pin) return null;
    if (pin.value != null) return pin.value;
    const e = ctx.resolveInput(node, pinName);
    return e;
  }
  function classBase(cls) {
    if (cls == null) return null;
    return String(typeof cls === 'object' ? (cls.v || cls.s || '') : cls).replace(/_C$/, '').trim() || null;
  }
  function castTargetType(node) {
    const m = /^Cast:\s*(.+)$/.exec(node.title);
    if (m) return m[1].trim();
    const asPin = node.pins.find(function (p) { return p.dir === 'out' && /^As /.test(p.name); });
    if (asPin && asPin.type) return asPin.type;
    return 'Object';
  }
  function retNameHint(node, retPin) {
    if (retPin.type && retPin.type !== 'exec') return singular(typeInner(retPin.type)) || retPin.type;
    const parts = /::/.test(node.title) ? node.title.split('::')[1] : node.title;
    return parts.replace(/^(Get|Conv|Make)/, '') || 'result';
  }
  function typeInner(type) {
    if (!type) return null;
    const m = /^Array<(.+)>$/.exec(type);
    return m ? m[1] : type;
  }
  function singular(name) {
    if (!name) return name;
    return name.replace(/List$/, '').replace(/s$/, '');
  }

  /* --------------------------------------------------------------------------
   * 6. Language emitters
   * ------------------------------------------------------------------------ */

  function makeEmitter(lang) {
    const isCpp = lang === 'cpp';
    const isTs = lang === 'ts';

    function ind(n) { return '    '.repeat(n); }
    // C++ uses PascalCase identifiers (UE convention); JS/TS keep camelCase.
    function nm(name) { return isCpp ? pascal(name) : name; }

    function expr(e) {
      if (e == null) return isCpp ? 'nullptr' : 'null';
      switch (e.t) {
        case 'lit':
          if (e.type === 'string') return JSON.stringify(e.v);
          if (e.type === 'bool') return String(e.v);
          return String(e.v);
        case 'raw': return e.s;
        case 'id': return nm(e.n);
        case 'field': return (isCpp ? 'this->' : 'this.') + nm(e.n);
        case 'member': return expr(e.o) + (isCpp ? '->' : '.') + nm(e.n);
        case 'index': return expr(e.o) + '[' + expr(e.i) + ']';
        case 'bin':
          return '(' + expr(e.a) + ' ' + e.op + ' ' + expr(e.b) + ')';
        case 'un':
          return e.op + expr(e.e);
        case 'struct': return structLit(e);
        case 'arr': {
          const items = e.items.map(expr);
          return isCpp ? '{ ' + items.join(', ') + ' }' : '[' + items.join(', ') + ']';
        }
        case 'cast':
          if (isCpp) return 'Cast<' + cppType(e.type) + '>(' + expr(e.e) + ')';
          if (isTs) return '(' + expr(e.e) + ' as ' + tsType(e.type) + ')';
          return expr(e.e) + ' /* as ' + e.type + ' */';
        case 'call': {
          const args = e.args.map(expr).join(', ');
          if (e.target) return expr(e.target) + (isCpp ? '->' : '.') + e.fn + '(' + args + ')';
          if (e.ns) return e.ns + (isCpp ? '::' : '.') + e.fn + '(' + args + ')';
          return e.fn + '(' + args + ')';
        }
        default: return '/*expr*/';
      }
    }

    // Struct literal: JS/TS -> { x: 1, y: 2 } ; C++ -> FVector(1, 2) when known.
    var CPP_STRUCTS = { Vector: 'FVector', Vector2D: 'FVector2D', Rotator: 'FRotator', Transform: 'FTransform', LinearColor: 'FLinearColor', Color: 'FColor', Quat: 'FQuat' };
    function structLit(e) {
      if (isCpp) {
        const ctor = e.type && CPP_STRUCTS[e.type.replace(/^F/, '')];
        const vals = e.fields.map(function (f) { return expr(f.e); });
        if (ctor) return ctor + '(' + vals.join(', ') + ')';
        return '{ ' + vals.join(', ') + ' }';
      }
      const body = e.fields.map(function (f) { return f.name + ': ' + expr(f.e); }).join(', ');
      return '{ ' + body + ' }';
    }

    function stmt(s, depth) {
      const pad = ind(depth);
      switch (s.t) {
        case 'comment': return pad + '// ' + s.s;
        case 'vardecl': {
          if (isCpp) return pad + cppType(s.type) + ' ' + nm(s.name) + ' = ' + expr(s.e) + ';';
          if (isTs) return pad + 'const ' + s.name + ': ' + tsType(s.type) + ' = ' + expr(s.e) + ';';
          return pad + 'const ' + s.name + ' = ' + expr(s.e) + ';';
        }
        case 'assign': return pad + expr(s.target) + ' = ' + expr(s.e) + ';';
        case 'expr': return pad + expr(s.e) + ';' + (s.note ? '  // ' + s.note : '');
        case 'return': {
          if (!s.rets || !s.rets.length) return pad + 'return;';
          if (s.rets.length === 1) return pad + 'return ' + expr(s.rets[0].expr) + ';';
          const obj = s.rets.map(function (r) { return r.name + ': ' + expr(r.expr); }).join(', ');
          return pad + 'return { ' + obj + ' };';
        }
        case 'if': {
          const lines = [pad + 'if (' + expr(s.cond) + ') {'];
          block(s.then, depth + 1, lines);
          if (s.else && s.else.length) {
            lines.push(pad + '} else {');
            block(s.else, depth + 1, lines);
          }
          lines.push(pad + '}');
          return lines.join('\n');
        }
        case 'switch': {
          const lines = [pad + 'switch (' + expr(s.sel) + ') {'];
          s.cases.forEach(function (c) {
            lines.push(ind(depth + 1) + 'case ' + caseLabel(c.label) + ':');
            block(c.body, depth + 2, lines);
            lines.push(ind(depth + 2) + 'break;');
          });
          if (s.def && s.def.length) {
            lines.push(ind(depth + 1) + 'default:');
            block(s.def, depth + 2, lines);
            lines.push(ind(depth + 2) + 'break;');
          }
          lines.push(pad + '}');
          return lines.join('\n');
        }
        case 'foreach': {
          const lines = [];
          if (isCpp) lines.push(pad + 'for (auto& ' + nm(s.elem) + ' : ' + expr(s.arr) + ') {');
          else lines.push(pad + 'for (const ' + s.elem + ' of ' + expr(s.arr) + ') {');
          block(s.body, depth + 1, lines);
          lines.push(pad + '}');
          return lines.join('\n');
        }
        case 'forrange': {
          const lo = expr(s.first), hi = expr(s.last);
          const lines = [];
          const decl = isCpp ? 'int32 ' : 'let ';
          const iv = nm(s.idx);
          lines.push(pad + 'for (' + decl + iv + ' = ' + lo + '; ' + iv + ' <= ' + hi + '; ' + iv + '++) {');
          block(s.body, depth + 1, lines);
          lines.push(pad + '}');
          return lines.join('\n');
        }
        default: return pad + '/* stmt */';
      }
    }

    function caseLabel(l) {
      l = String(l);
      if (/^".*"$/.test(l)) return l;            // already a quoted string case
      if (/^-?\d+$/.test(l)) return l;
      return JSON.stringify(l);
    }

    function block(stmts, depth, lines) {
      if (!stmts || !stmts.length) { lines.push(ind(depth) + (isCpp ? '// (empty)' : '// (empty)')); return; }
      stmts.forEach(function (s) { lines.push(stmt(s, depth)); });
    }

    function method(m, depth) {
      const pad = ind(depth);
      const lines = [];
      const params = m.params.map(function (p) {
        if (isCpp) return cppType(p.type) + ' ' + pascal(p.name);
        if (isTs) return p.name + ': ' + tsType(p.type);
        return p.name;
      }).join(', ');

      const tag = m.isOverride ? '  // override' : (m.kind === 'customEvent' ? '  // custom event' : '');
      if (isCpp) {
        const rt = m.returns && m.returns.length ? cppType(m.returns[0].name ? guessRet(m) : 'void') : 'void';
        lines.push(pad + rt + ' ' + pascal(m.name) + '(' + params + ') {' + tag);
      } else if (isTs) {
        const rt = m.returns && m.returns.length ? (m.returns.length === 1 ? tsType(guessRet(m)) : 'object') : 'void';
        lines.push(pad + m.name + '(' + params + '): ' + rt + ' {' + tag);
      } else {
        lines.push(pad + m.name + '(' + params + ') {' + tag);
      }
      block(m.body, depth + 1, lines);
      lines.push(pad + '}');
      return lines.join('\n');
    }

    function guessRet(m) {
      // crude: not enough info, use 'auto'
      return 'auto';
    }

    function field(v, depth) {
      const pad = ind(depth);
      const fname = camel(v.name);
      if (isCpp) {
        return pad + 'UPROPERTY(BlueprintReadWrite)\n' + pad + cppType(v.type) + ' ' + pascal(v.name) + ';';
      }
      const def = defaultExpr(v);
      if (isTs) {
        return pad + fname + ': ' + tsType(v.type) + (def != null ? ' = ' + expr(def) : '') + ';';
      }
      return pad + 'this.' + fname + ' = ' + (def != null ? expr(def) : 'null') + ';';
    }

    function render(model) {
      const lines = [];
      if (isCpp) {
        lines.push('// Generated from Blueprint: ' + model.name + ' (Parent: ' + model.parent + ')');
        lines.push('UCLASS()');
        lines.push('class ' + cppClassName(model.name) + ' : public ' + cppClassName(model.parent) + ' {');
        lines.push('    GENERATED_BODY()');
        lines.push('public:');
        model.fields.forEach(function (v) { lines.push(field(v, 1)); });
        if (model.fields.length) lines.push('');
        model.methods.forEach(function (m) { lines.push(method(m, 1)); lines.push(''); });
        lines.push('};');
      } else {
        lines.push('// Generated from Blueprint: ' + model.name + ' (Parent: ' + model.parent + ')');
        lines.push('class ' + model.name + ' extends ' + model.parent + ' {');
        if (isTs) {
          model.fields.forEach(function (v) { lines.push(field(v, 1)); });
          if (model.fields.length) lines.push('');
        } else {
          lines.push(ind(1) + 'constructor() {');
          lines.push(ind(2) + 'super();');
          model.fields.forEach(function (v) { lines.push(field(v, 2)); });
          lines.push(ind(1) + '}');
          lines.push('');
        }
        model.methods.forEach(function (m) { lines.push(method(m, 1)); lines.push(''); });
        lines.push('}');
      }
      return lines.join('\n');
    }

    return { render: render };
  }

  /* ---- type mapping ---- */
  function typeOf() { return 'auto'; }

  function tsType(t) {
    if (!t || t === 'auto' || t === 'exec') return 'any';
    const arr = /^Array<(.+)>$/.exec(t);
    if (arr) return tsType(arr[1]) + '[]';
    switch (t) {
      case 'int': case 'int32': case 'integer': case 'byte': case 'float': case 'double': return 'number';
      case 'bool': case 'boolean': return 'boolean';
      case 'string': return 'string';
      case 'name': case 'text': return 'string';
      default: return t; // class / struct name kept verbatim
    }
  }

  function cppType(t) {
    if (!t || t === 'auto' || t === 'exec') return 'auto';
    const arr = /^Array<(.+)>$/.exec(t);
    if (arr) return 'TArray<' + cppType(arr[1]) + '>';
    switch (t) {
      case 'int': case 'integer': return 'int32';
      case 'int32': return 'int32';
      case 'byte': return 'uint8';
      case 'float': return 'float';
      case 'double': return 'double';
      case 'bool': case 'boolean': return 'bool';
      case 'string': return 'FString';
      case 'name': return 'FName';
      case 'text': return 'FText';
      case 'Vector': return 'FVector';
      case 'Rotator': return 'FRotator';
      case 'Transform': return 'FTransform';
      case 'LinearColor': return 'FLinearColor';
      default:
        if (/^(JsonLibrary\w+)$/.test(t)) return 'F' + t;
        if (/(Actor|Pawn|Controller|Component|Widget|HUD|GameMode)$/.test(t) || /^(BP_|WBP_|A[A-Z]|U[A-Z])/.test(t)) {
          return (/^(BP_|WBP_)/.test(t) ? t : t) + '*';
        }
        return t;
    }
  }

  function cppClassName(name) {
    if (/^(A|U|F)[A-Z]/.test(name)) return name;
    if (/Actor|Pawn|Controller|HUD|GameMode|Character/.test(name)) return 'A' + name;
    return name;
  }

  /* --------------------------------------------------------------------------
   * 7. Public API
   * ------------------------------------------------------------------------ */
  function generate(text, lang) {
    const bp = parse(text);
    const model = generateIR(bp);
    const emitter = makeEmitter(lang || 'js');
    return emitter.render(model);
  }

  const API = { parse: parse, generate: generate };

  // Export for browser + Node.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = API;
  }
  root.BPTranslator = API;

  // Minimal CLI:  node translator.js input.txt [js|ts|cpp]
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    const fs = require('fs');
    const file = process.argv[2];
    const lang = process.argv[3] || 'js';
    if (!file) { console.error('usage: node translator.js <export.txt> [js|ts|cpp]'); process.exit(1); }
    const txt = fs.readFileSync(file, 'utf8');
    if (lang === 'all') {
      ['js', 'ts', 'cpp'].forEach(function (l) {
        console.log('\n/* ===== ' + l.toUpperCase() + ' ===== */\n');
        console.log(generate(txt, l));
      });
    } else {
      console.log(generate(txt, lang));
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
