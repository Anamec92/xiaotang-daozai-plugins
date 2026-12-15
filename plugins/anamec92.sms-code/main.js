// 岛仔插件：短信验证码
// MIT License, Copyright (c) 2026 Anamec92
//
// 手机连接（Phone Link）收到短信后，Windows 通知中心会留下一条通知。
// 配套的采集脚本把验证码写进本机 JSON，本插件通过带 token 的本机回环地址读取，
// 把验证码固定在岛上；点「已使用」或到期后自动撤下。
//
// refresh / action 每次都会从头执行，所以当前验证码和已撤下的记录都放在 storage 里。
// storage 形状：{v, current, handled, last}
//   current  当前固定在岛上的验证码 {code, from, at, id, manual}，只在这一步保留
//   handled  已经撤下的去重信息 {id, at, h}，不保存验证码
//   last     最近一次结果 {id, from, at, result, until}，不保存验证码

var DATA_VERSION = 1;
var DEFAULT_TITLE = "验证码";
var DEFAULT_SOURCE = "手机连接";
var DEFAULT_TTL = 5;
var MAX_SOURCE_TEXT = 12000;
var RESULT_LINGER = 600; // 结果页保留 10 分钟，之后回到空闲

// 强关键词：出现这些词才把附近的数字当成验证码。
var STRONG = /(验证码|校验码|动态密码|动态码|确认码|登录码|安全码|激活码|一次性密码|动态口令|\bverification\s*code\b|\bsecurity\s*code\b|\bauth(?:entication)?\s*code\b|\bone[-\s]?time\b|\bpasscode\b|\botp\b|認証コード|인증번호|\bcode\b)/i;
// 负向词：订单号、金额、电话号码等不能当验证码。
var NEGATIVE = /(订单|单号|快递|运单|物流|包裹|发票|金额|合计|实付|应付|电话|手机号|手机号码|尾号|邮编|会议号|序号|编号|order|invoice|amount|phone|tracking|meeting|card ending)/i;

function str(value) {
    return typeof value === "string" ? value : (value == null ? "" : String(value));
}

function numberOr(value, fallback) {
    var parsed = typeof value === "number" ? value : parseFloat(value);
    return isFinite(parsed) ? parsed : fallback;
}

function pad2(value) {
    return value < 10 ? "0" + value : "" + value;
}

// 去掉控制字符、零宽字符，压掉多余空白，并限制字符数。
function clean(value, max) {
    var text = str(value)
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/[\u200b-\u200d\ufeff\u2060]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    var chars = typeof Array.from === "function" ? Array.from(text) : text.split("");
    return chars.length > max ? chars.slice(0, max).join("") : text;
}

function readConfig(input) {
    var settings = input.settings || {};
    var title = clean(settings.title, 12) || DEFAULT_TITLE;
    var sourceName = clean(settings.source_name, 12) || DEFAULT_SOURCE;
    var ttl = Math.floor(numberOr(settings.ttl, DEFAULT_TTL));
    if (!isFinite(ttl) || ttl < 1) ttl = 1;
    if (ttl > 30) ttl = 30;
    var now = Math.floor(numberOr(input.now, Date.now()) / 1000);
    var tz = input.tz && isFinite(input.tz.offset_minutes) ? input.tz.offset_minutes : null;
    return { title: title, sourceName: sourceName, ttl: ttl, now: now, tz: tz };
}

function normalizeCode(value) {
    var raw = str(value)
        .replace(/[\uff10-\uff19]/g, function (ch) {
            return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
        })
        .replace(/[\s\-_]/g, "")
        .toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(raw)) return "";
    return raw;
}

// 只保存不可逆的短哈希，用来在没有通知 id 时去重；不保存验证码本身。
function hashCode(code) {
    var hash = 2166136261;
    for (var i = 0; i < code.length; i++) {
        hash ^= code.charCodeAt(i);
        hash = (hash * 16777619) >>> 0;
    }
    return ("00000000" + hash.toString(16)).slice(-8);
}

function readStorage(input) {
    var raw = input.storage;
    var state = { current: null, handled: null, last: null };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return state;
    var current = raw.current;
    if (current && typeof current === "object" && normalizeCode(current.code)) {
        var currentId = clean(current.id, 80);
        if (currentId.indexOf("id:") === 0) currentId = currentId.slice(3);
        state.current = {
            code: normalizeCode(current.code),
            from: current.manual === true ? "手动输入" : "",
            at: Math.floor(numberOr(current.at, 0)),
            id: currentId,
            manual: current.manual === true
        };
    }
    var handled = raw.handled;
    if (handled && typeof handled === "object") {
        var handledCode = normalizeCode(handled.code);
        var handledId = clean(handled.id, 80);
        if (handledId.indexOf("id:") === 0) handledId = handledId.slice(3);
        var handledAt = Math.floor(numberOr(handled.at, 0));
        var handledHash = clean(handled.h, 16) || (handledCode ? hashCode(handledCode) : "");
        if (handledId || handledAt || handledHash) {
            state.handled = { id: handledId, at: handledAt, h: handledHash };
        }
    }
    var last = raw.last;
    if (last && typeof last === "object" && (last.result === "used" || last.result === "expired")) {
        var lastId = clean(last.id, 80);
        if (lastId.indexOf("id:") === 0) lastId = lastId.slice(3);
        state.last = {
            id: lastId,
            from: clean(last.from, 24) === "手动输入" ? "手动输入" : "",
            at: Math.floor(numberOr(last.at, 0)),
            result: last.result,
            until: Math.floor(numberOr(last.until, 0))
        };
    }
    return state;
}

function readSource(input) {
    var source = input.source;
    if (!source || source.status !== "ready" || typeof source.text !== "string") {
        return { ready: false, text: "" };
    }
    return { ready: true, text: source.text.slice(0, MAX_SOURCE_TEXT) };
}

function clockAt(seconds, tzOffset) {
    var offset = tzOffset;
    if (offset == null || !isFinite(offset)) offset = -new Date(seconds * 1000).getTimezoneOffset();
    var date = new Date((seconds + offset * 60) * 1000);
    return pad2(date.getUTCHours()) + ":" + pad2(date.getUTCMinutes());
}

function expiresText(now, expiresAt) {
    var left = expiresAt - now;
    if (left <= 0) return "已过期";
    if (left < 60) return Math.ceil(left) + " 秒后过期";
    return Math.ceil(left / 60) + " 分钟后过期";
}

function normalizeDigits(text) {
    return str(text)
        .replace(/[\uff10-\uff19]/g, function (ch) {
            return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
        })
        .replace(/[\u200b-\u200d\ufeff\u2060]/g, "");
}

function scoreCandidate(text, code, start, end) {
    var before = text.slice(Math.max(0, start - 45), start);
    var after = text.slice(end, Math.min(text.length, end + 45));
    var window = before + " " + after;
    var score = 0;
    if (STRONG.test(window)) score += 80;
    if (NEGATIVE.test(window)) score -= 70;
    if (code.length === 6) score += 12;
    else if (code.length === 8) score += 8;
    else if (code.length === 4) score += 2;
    else score += 4;
    if (/^(19|20)\d{2}$/.test(code)) score -= 50;
    if (/https?:\/\/\S*$/i.test(before) || /^\S*\.(com|cn|net|org|io)\b/i.test(after)) score -= 40;
    return score;
}

// 从一段短信文字里挑最像验证码的数字。宁可漏，不可把订单号当成验证码。
function extractCode(text) {
    var source = normalizeDigits(text);
    var best = "";
    var bestScore = 0;
    var match;
    var primary = /\d{4,8}/g;
    while ((match = primary.exec(source))) {
        var start = match.index;
        var end = start + match[0].length;
        if (start > 0 && /\d/.test(source.charAt(start - 1))) continue;
        if (end < source.length && /\d/.test(source.charAt(end))) continue;
        var score = scoreCandidate(source, match[0], start, end);
        if (score > bestScore) {
            bestScore = score;
            best = match[0];
        }
    }
    // 123 456 / 1234-5678 这类分组写法
    var grouped = /\d{3}[ -]\d{3,4}|\d{4}[ -]\d{4}/g;
    while ((match = grouped.exec(source))) {
        var digits = match[0].replace(/[ -]/g, "");
        if (!/^\d{6,8}$/.test(digits)) continue;
        var groupedStart = match.index;
        var groupedEnd = groupedStart + match[0].length;
        if (groupedStart > 0 && /\d/.test(source.charAt(groupedStart - 1))) continue;
        if (groupedEnd < source.length && /\d/.test(source.charAt(groupedEnd))) continue;
        var groupedScore = scoreCandidate(source, digits, groupedStart, groupedEnd);
        if (groupedScore > bestScore) {
            bestScore = groupedScore;
            best = digits;
        }
    }
    return bestScore >= 70 ? best : "";
}

function parsePayload(text) {
    var raw = str(text).replace(/^\ufeff/, "").trim();
    if (!raw) return null;
    if (raw.charAt(0) === "{" || raw.charAt(0) === "[") {
        try {
            var value = JSON.parse(raw);
            if (Array.isArray(value)) value = value.length ? value[value.length - 1] : null;
            if (value && typeof value === "object") {
                if (Array.isArray(value.codes) && value.codes.length) {
                    value = value.codes[value.codes.length - 1];
                }
                if (value && typeof value === "object") {
                    var code = normalizeCode(value.code);
                    // 兼容旧来源的正文：只在解析时临时使用，不写进 storage。
                    var body = clean(value.text || value.body || value.content, 600);
                    var at = Math.floor(numberOr(value.at != null ? value.at : value.received_at, 0));
                    if (at > 1e12) at = Math.floor(at / 1000);
                    if (!code && body) code = extractCode(body);
                    var used = value.used === true || numberOr(value.used_at, 0) > 0;
                    return {
                        code: code,
                        at: at,
                        id: clean(value.id || value.notification_id, 64),
                        used: used
                    };
                }
            }
        } catch (error) {
            // 不是 JSON 就按纯文本继续往下处理
        }
    }
    return {
        code: extractCode(raw),
        at: 0,
        id: "",
        used: false
    };
}

function recordId(payload, at) {
    if (payload.id) return payload.id;
    if (payload.code) return "h:" + hashCode(payload.code) + ":" + at;
    return "at:" + at;
}

function metaFor(payload, at, code) {
    return {
        id: recordId(payload, at),
        at: at,
        h: code ? hashCode(code) : ""
    };
}

function isSamePayload(record, payload, at) {
    if (!record) return false;
    if (record.id && payload.id && record.id === payload.id) return true;
    if (Math.abs((record.at || 0) - at) < 180) {
        if (record.h && payload.code) return record.h === hashCode(payload.code);
        return !record.h && !payload.code;
    }
    return false;
}

function resolveCurrent(config, state, source) {
    var payload = source.ready ? parsePayload(source.text) : null;
    var current = state.current;
    // 来源名称只使用插件设置里的固定名称，不再使用通知标题/正文里的发送方。
    if (current) current.from = current.manual ? "手动输入" : config.sourceName;
    if (state.last) state.last.from = state.last.from === "手动输入" ? "手动输入" : config.sourceName;
    if (payload) {
        var at = payload.at > 0 ? payload.at : (current ? current.at : config.now);
        if (at > config.now + 300) at = config.now; // 时钟偏差保护
        if (payload.used) {
            // 采集器发现这条验证码已经用过：按 id/at 匹配后立即撤下，不保留验证码。
            var currentMeta = current
                ? { id: current.id, at: current.at, h: hashCode(current.code) }
                : null;
            if (current && isSamePayload(currentMeta, payload, at)) {
                state.handled = currentMeta;
                state.last = {
                    id: currentMeta.id,
                    from: current.from,
                    at: current.at,
                    result: "used",
                    until: config.now + RESULT_LINGER
                };
                current = null;
            } else if (!isSamePayload(state.handled, payload, at)) {
                var usedMeta = metaFor(payload, at, payload.code);
                state.handled = usedMeta;
                if (!state.last || state.last.result !== "used") {
                    state.last = {
                        id: usedMeta.id,
                        from: config.sourceName,
                        at: at,
                        result: "used",
                        until: config.now + RESULT_LINGER
                    };
                }
            }
        } else if (payload.code) {
            var sameMeta = current
                ? { id: current.id, at: current.at, h: hashCode(current.code) }
                : null;
            var sameAsCurrent = current && isSamePayload(sameMeta, payload, at);
            if (sameAsCurrent) {
                current.from = current.manual ? "手动输入" : config.sourceName;
            } else if (!isSamePayload(state.handled, payload, at)) {
                var newer = !current || at >= (current.at || 0) - 90;
                if (newer) {
                    current = {
                        code: payload.code,
                        from: config.sourceName,
                        at: at,
                        id: recordId(payload, at),
                        manual: false
                    };
                    state.handled = null;
                    state.last = null;
                }
            }
        }
    }
    if (current) {
        current.expiresAt = (current.at || config.now) + config.ttl * 60;
        if (config.now >= current.expiresAt) {
            // 到期立即从 storage 清掉验证码，只留结果和时间。
            state.handled = { id: current.id, at: current.at, h: hashCode(current.code) };
            state.last = {
                id: current.id,
                from: current.from,
                at: current.at,
                result: "expired",
                until: current.expiresAt + RESULT_LINGER
            };
            current = null;
        }
    }
    state.current = current;
    if (state.last && config.now >= state.last.until) state.last = null;
    return state;
}

function makeActions(active, code) {
    var actions = [];
    if (active && code) {
        actions.push({ id: "copy", label: "复制", copy: code });
        actions.push({ id: "dismiss", label: "已使用" });
    }
    actions.push({ id: "save", label: "保存" });
    return actions;
}

function makeFields() {
    return [{ key: "code", label: "手动输入验证码", max: 12 }];
}

function render(config, state, alert) {
    var current = state.current;
    var active = !!current;
    var last = state.last && config.now < state.last.until ? state.last : null;
    var code = current ? current.code : "";
    var from = current ? current.from : (last ? last.from : "");
    var actions = makeActions(active, code);
    var fields = makeFields();
    var status;

    if (active) {
        status = {
            state: "succeeded",
            label: config.title + " " + code,
            summary: "来自 " + (from || config.sourceName) + " · " + clockAt(current.at, config.tz) + " 收到 · " + expiresText(config.now, current.expiresAt),
            actions: actions,
            fields: fields
        };
    } else if (last && last.result === "used") {
        status = {
            state: "idle",
            label: config.title + "已使用",
            summary: (from || config.sourceName) + " · " + clockAt(last.at, config.tz) + " 收到 · 已使用",
            actions: actions,
            fields: fields
        };
    } else if (last && last.result === "expired") {
        status = {
            state: "paused",
            label: config.title + "已过期",
            summary: (from || config.sourceName) + " · " + clockAt(last.at, config.tz) + " 收到 · 已过期",
            actions: actions,
            fields: fields
        };
    } else {
        status = {
            state: "idle",
            label: "等待短信验证码",
            summary: "用「" + config.sourceName + "」收到验证码后，会自动固定到岛上。",
            actions: actions,
            fields: fields
        };
    }
    if (alert) status.alert = alert;

    var nodes = [
        { rect: [0, 0, 387, 150], r: 16, fill: "$card" },
        { text: "短信验证码", at: [20, 27], size: 12, weight: 650, fill: "$muted" },
        {
            text: from || config.sourceName,
            at: [367, 27],
            size: 11,
            align: "right",
            fill: "$dim",
            max_width: 150,
            lines: 1
        },
        { line: [20, 39, 367, 39], stroke: "$track", width: 1 }
    ];

    if (active) {
        nodes.push({
            id: "code",
            text: code,
            at: [193, 95],
            size: 54,
            weight: 800,
            align: "center",
            fill: "$accent",
            roll: true,
            max_width: 340,
            hit: { copy: code },
            hover: { hint: "点按复制", opacity: 1, lift: 1 }
        });
        nodes.push({
            text: clockAt(current.at, config.tz) + " 收到 · " + expiresText(config.now, current.expiresAt),
            at: [193, 127],
            size: 11,
            align: "center",
            fill: "$muted"
        });
        nodes.push({ text: "点按复制，或用「已使用」撤下", at: [193, 143], size: 9, align: "center", fill: "$dim" });
    } else if (last && last.result === "used") {
        nodes.push({ text: "已使用", at: [193, 95], size: 42, weight: 800, align: "center", fill: "$dim" });
        nodes.push({ text: "验证码已使用 · 等下一条短信", at: [193, 127], size: 11, align: "center", fill: "$muted" });
    } else if (last && last.result === "expired") {
        nodes.push({ text: "已过期", at: [193, 95], size: 42, weight: 800, align: "center", fill: "$dim" });
        nodes.push({ text: "验证码已过期 · 等下一条短信", at: [193, 127], size: 11, align: "center", fill: "$muted" });
    } else {
        nodes.push({ text: "------", at: [193, 95], size: 50, weight: 800, align: "center", fill: "$dim" });
        nodes.push({ text: "等待" + config.sourceName + "的短信", at: [193, 127], size: 11, align: "center", fill: "$muted" });
        nodes.push({ text: "收到后自动固定在岛上，用完点「已使用」", at: [193, 143], size: 9, align: "center", fill: "$dim" });
    }

    var pinned = null;
    if (active) {
        pinned = {
            text: config.title,
            value: code,
            primary: { action: "copy", label: "复制" }
        };
    } else {
        // 空闲时保留一个很小、没有内容的常驻位，让岛仔认为插件可见，按 5 秒轮询；
        // 看不见内容，但新验证码能在 5 秒内出来。
        pinned = { canvas: { width: 24, fit_width: true, nodes: [] } };
    }

    return {
        status: status,
        canvas: { height: 150, nodes: nodes },
        pinned: pinned,
        notice: {
            id: "sms-code-setup-v3",
            title: "短信验证码",
            body: "在「授权数据源」粘贴 endpoint.txt 里的带 token 地址；打开「在岛上常驻显示」。用完点「已使用」撤下。"
        },
        storage: {
            v: DATA_VERSION,
            current: current
                ? {
                    code: current.code,
                    from: current.from,
                    at: current.at,
                    id: current.id,
                    manual: current.manual === true
                }
                : null,
            handled: state.handled
                ? { id: state.handled.id, at: state.handled.at, h: state.handled.h }
                : null,
            last: state.last
                ? { id: state.last.id, from: state.last.from, at: state.last.at, result: state.last.result, until: state.last.until }
                : null
        }
    };
}
function refresh(input) {
    var config = readConfig(input);
    var state = readStorage(input);
    state = resolveCurrent(config, state, readSource(input));
    return render(config, state, "");
}

function action(input) {
    var config = readConfig(input);
    var state = readStorage(input);
    var id = input.action && input.action.id ? input.action.id : "";
    var form = input.action && input.action.form ? input.action.form : {};
    var alert = "";

    if (id === "dismiss") {
        if (state.current) {
            var meta = { id: state.current.id, at: state.current.at, h: hashCode(state.current.code) };
            state.handled = meta;
            state.last = {
                id: meta.id,
                from: state.current.from,
                at: state.current.at,
                result: "used",
                until: config.now + RESULT_LINGER
            };
            state.current = null;
        }
    } else if (id === "save") {
        var code = normalizeCode(form.code) || extractCode(form.code);
        if (!code) {
            alert = "请输入 4 到 8 位验证码";
        } else {
            state.current = {
                code: code,
                from: "手动输入",
                at: config.now,
                id: "manual:" + config.now,
                manual: true
            };
            state.handled = null;
            state.last = null;
        }
    }

    state = resolveCurrent(config, state, readSource(input));
    return render(config, state, alert);
}
