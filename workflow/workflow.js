ObjC.import('Foundation');

const files = $.NSFileManager.defaultManager;
const clientPrefix = 'alfred-sms';
const smsWindow = 5 * 60 * 1000;
const gmailWindow = 10 * 60 * 1000;

function env(name) {
    return ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey(name));
}

const home = env('HOME');
const dataDirectory = env('alfred_workflow_data') ||
    home + '/Library/Application Support/Alfred/Workflow Data/com.ting.alfred';
const accountsFile = dataDirectory + '/gmail-accounts.json';
const rulesFile = dataDirectory + '/gmail-rules.txt';

function readFile(path) {
    const data = $.NSData.dataWithContentsOfFile(path);
    return data.isNil() ? '' : text(data) || '';
}

function writeSettings(path, value) {
    const ready = files.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
        dataDirectory, true, $({ NSFilePosixPermissions: 448 }), null
    );
    if (!ready || !$(value).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null)) {
        throw Error('Alfred could not save the settings.');
    }
}

function validAccount(account) {
    return typeof account === 'string' && !account.startsWith('-') && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account);
}

function readAccounts() {
    const legacy = readFile(dataDirectory + '/gmail-account').trim().toLowerCase();
    const accounts = new Map();
    if (validAccount(legacy)) accounts.set(legacy, { account: legacy, client: clientPrefix });
    try {
        const saved = JSON.parse(readFile(accountsFile) || '[]');
        for (const entry of saved) {
            if (entry && validAccount(entry.account) && /^alfred-sms(?:-[0-9a-f]{24})?$/.test(entry.client)) {
                accounts.set(entry.account.toLowerCase(), { account: entry.account.toLowerCase(), client: entry.client });
            }
        }
    } catch (_) {
        // An unreadable Gmail configuration must not block SMS or the original account.
    }
    return Array.from(accounts.values());
}

function clientFor(account) {
    const digest = finish(start('/bin/sh', [
        '-c', 'printf "%s" "$1" | /usr/bin/shasum -a 256', 'alfred-sms', account
    ]));
    if (!digest.ok || !/^[0-9a-f]{64}\s/.test(digest.text)) throw Error('Could not create the Gmail client name.');
    return clientPrefix + '-' + digest.text.slice(0, 24);
}

function text(data) {
    return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
}

function start(path, args, timeout) {
    const task = $.NSTask.alloc.init;
    const output = $.NSPipe.pipe;
    if (timeout) {
        // Bound external requests without writing message bodies or codes to disk.
        task.executableURL = $.NSURL.fileURLWithPath('/usr/bin/perl');
        task.arguments = ['-e', `
            my $timeout = shift;
            my $pid = fork();
            die "fork failed" unless defined $pid;
            if ($pid == 0) { exec @ARGV or exit 127; }
            $SIG{ALRM} = sub { kill 'KILL', $pid; waitpid($pid, 0); exit 124; };
            alarm $timeout;
            waitpid($pid, 0);
            exit($? & 127 ? 1 : $? >> 8);
        `, String(timeout), path].concat(args);
    } else {
        task.executableURL = $.NSURL.fileURLWithPath(path);
        task.arguments = args;
    }
    task.standardInput = $.NSFileHandle.fileHandleWithNullDevice;
    task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
    task.standardOutput = output;
    task.launch;
    return { task: task, output: output };
}

function finish(command) {
    const data = command.output.fileHandleForReading.readDataToEndOfFile;
    command.task.waitUntilExit;
    return {
        ok: command.task.terminationStatus === 0,
        text: text(data) || ''
    };
}

function jsonRows(command, key) {
    const result = finish(command);
    if (!result.ok) throw Error('Lookup failed');
    if (!result.text.trim()) return [];
    const value = JSON.parse(result.text);
    const rows = key ? value[key] : value;
    if (rows == null) return [];
    if (!Array.isArray(rows)) throw Error('Unexpected lookup response');
    return rows;
}

function gogPath() {
    const paths = (env('PATH') || '').split(':').concat('/opt/homebrew/bin', '/usr/local/bin');
    const folder = paths.find(function (path) {
        return path.startsWith('/') && files.isExecutableFileAtPath(path + '/gog');
    });
    return folder ? folder + '/gog' : '';
}

function attributedText(hex) {
    const marker = hex.indexOf('84012B');
    if (marker === -1) return '';
    const body = hex.slice(marker + 6);
    const first = parseInt(body.slice(0, 2), 16);
    const offset = (first & 128) ? 4 : 2;
    const length = parseInt(body.slice(0, offset), 16) & 32767;
    const bytes = body.slice(offset, offset + length * 2).match(/../g);
    if (!bytes) return '';
    try {
        return decodeURIComponent('%' + bytes.join('%'));
    } catch (_) {
        return '';
    }
}

function smsCandidate(now) {
    const db = home + '/Library/Messages/chat.db';
    function query(sql) {
        return jsonRows(start('/usr/bin/sqlite3', ['-readonly', '-json', db, sql]));
    }
    const columns = query("SELECT name FROM pragma_table_info('message') WHERE name = 'attributedBody'");
    const bodyColumn = columns.length ? 'hex(attributedBody)' : "''";
    const cutoff = (Math.floor((now - smsWindow) / 1000) - 978307200) + '000000000';
    const rows = query(
        'SELECT text, ' + bodyColumn + ' AS body, date / 1000000 + 978307200000 AS received ' +
        'FROM message WHERE date > ' + cutoff + ' ORDER BY date DESC'
    );
    for (const row of rows) {
        const match = (row.text || attributedText(row.body || '')).match(/[0-9]{4,6}/);
        if (match) return { code: match[0], source: 'SMS', received: row.received };
    }
    return null;
}

const verificationWords = /\b(?:verify|verification|authenticate|authentication|sign[ -]?in|log[ -]?in|one[ -]time|two[ -](?:step|factor)|confirm your (?:email|identity|account)|password reset|reset (?:your )?password)\b|验证|驗證|登录|登入|登錄|重置密码|認証|ログイン/i;
const verificationLabel = /\b(?:(?:verification|security|authentication|confirmation|one[ -]time|sign[ -]?in|log[ -]?in)[ -]+(?:code|password|passcode|PIN)|passcode|OTP)\b|验证码|驗證碼|校验码|动态码|動態碼|安全码|安全碼|認証コード|確認コード/i;
const genericCodeLabel = /^[ \t]*(?:your[ \t]+)?(?:code|pin)\b/i;
const genericCodePrompt = /^\s*(?:your[ \t]+)?(?:code|pin)\b(?:[ \t]*(?:is\b|[:=])|[ \t]*$)/im;
const unrelatedTopic = /\b(?:coupon|promo(?:tional)?|discount|postal|zip|referral|tracking|shipment|order|invoice|receipt|error code|status code)\b|优惠|優惠|邮编|郵編|订单|訂單|运单|運單|发票|發票|错误码|錯誤碼/i;
const unrelatedNumberLabel = /\b(?:order|tracking|invoice|receipt|shipment|reference|customer|account|postal|zip|phone|error|status|coupon|discount|promo)(?:[ \t]+(?:number|no\.?|id|code))?\b|订单号|訂單號|运单号|運單號|发票号|發票號|参考编号|參考編號|邮编|郵編|错误码|錯誤碼/i;
const digitsInMail = /(?<![a-z0-9])(?:[0-9]{3}[ \t-][0-9]{3}|[0-9]{4,8})(?![a-z0-9])/gi;
const alternateCode = new RegExp(String.raw`^[ \t]*(?:(?:or|and)\b[ \t]+|或(?:者)?[ \t]*|[,，/][ \t]*)` +
    '(' + digitsInMail.source + ')', 'i');
const labelTail = /(?:[ \t]*(?:\bis\b|\bas follows\b|是|为|為))?[ \t:=#「【（(“"*\-–—]*$/i;
const labelHead = /^[ \t,，:：)）】」*]*(?:\bis\b[ \t]+|是[ \t]*)?(?:(?:your|the)[ \t]+)?/i;
const enterCode = /(?:\b(?:use|enter|type|input)(?:[ \t]+(?:the|this|following|code|number|pin))*|(?:请|請)?(?:输入|輸入|使用))[ \t:=「【(“"*\-–—]*$/i;

function labelBefore(prefix, label) {
    const matches = Array.from(prefix.matchAll(new RegExp(label.source, 'gi')));
    const last = matches[matches.length - 1];
    if (!last) return false;
    const rest = prefix.slice(last.index + last[0].length);
    return labelTail.exec(rest)[0] === rest;
}

function labelAfter(suffix, label) {
    const rest = suffix.replace(labelHead, '');
    const match = label.exec(rest);
    return Boolean(match && match.index === 0);
}

function gmailCode(subject, body) {
    subject = (subject || '').normalize('NFKC');
    body = (body || '').normalize('NFKC');
    const message = subject + '\n' + body;
    const hasExplicitLabel = verificationLabel.test(message);
    const hasVerificationWords = verificationWords.test(message);
    const hasGenericPrompt = genericCodePrompt.test(message);
    if (!hasExplicitLabel && (unrelatedTopic.test(subject) || (!hasVerificationWords && !hasGenericPrompt))) return '';

    const scores = new Map();
    for (const field of [subject, body]) {
        // Remove dates before collecting numbers, so their components cannot become candidates.
        const lines = field.replace(/\b[0-9]{4}([./-])[0-9]{1,2}\1[0-9]{1,2}\b/g, ' ').split(/\r?\n/);
        let previousLine = '';
        for (const line of lines) {
            for (const candidate of line.matchAll(digitsInMail)) {
                const prefix = line.slice(0, candidate.index);
                const suffix = line.slice(candidate.index + candidate[0].length);
                if (labelBefore(prefix, unrelatedNumberLabel) || labelAfter(suffix, unrelatedNumberLabel)) continue;
                const surrounding = prefix + suffix;
                const onOwnLine = /^[ \t.*「」【】()“”"!。]*$/.test(surrounding);
                const code = candidate[0].replace(/[ \t-]/g, '');
                let score = 0;
                if (labelBefore(prefix, verificationLabel) || labelAfter(suffix, verificationLabel) ||
                    (onOwnLine && labelBefore(previousLine, verificationLabel))) {
                    score = 4;
                } else if (labelBefore(prefix, genericCodeLabel) || (onOwnLine && labelBefore(previousLine, genericCodeLabel)) ||
                    (hasVerificationWords && enterCode.test(prefix))) {
                    score = 3;
                } else if (/^(?:19|20)[0-9]{2}$/.test(code)) {
                    continue;
                } else if (onOwnLine) {
                    score = 2;
                } else if (verificationWords.test(line) || verificationWords.test(previousLine)) {
                    score = 1;
                }
                if (!score) continue;
                scores.set(code, Math.max(score, scores.get(code) || 0));
                const alternative = suffix.match(alternateCode);
                if (alternative) {
                    const alternate = alternative[1].replace(/[ \t-]/g, '');
                    scores.set(alternate, Math.max(score, scores.get(alternate) || 0));
                }
            }
            if (line.trim()) previousLine = line;
        }
    }
    if (!scores.size) return '';
    const best = Math.max(...scores.values());
    const bestCodes = Array.from(scores).filter(function (entry) { return entry[1] === best; });
    return bestCodes.length === 1 ? bestCodes[0][0] : '';
}

function gmailRulesText() {
    return files.fileExistsAtPath(rulesFile) ? readFile(rulesFile) : (env('gmail_custom_rules') || '');
}

function gmailRuleParts(line) {
    const parts = line.trim().match(/^([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)[ \t]+(subject|body)[ \t]+(.+)$/i);
    return parts ? { sender: parts[1].toLowerCase(), field: parts[2].toLowerCase(), source: parts[3] } : null;
}

function gmailRulePattern(source) {
    const pattern = new RegExp(source, 'gm');
    // The empty alternative reveals the number of captures without needing a sample.
    if (new RegExp('(?:' + source + ')|', 'm').exec('').length < 2) throw Error('Add a capture group for the code.');
    return pattern;
}

function readGmailRules(value) {
    const bySender = new Map();
    const invalid = [];
    const lines = (value || '').split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        const rule = gmailRuleParts(line);
        if (!rule) {
            invalid.push(index + 1);
            continue;
        }
        try {
            const pattern = gmailRulePattern(rule.source);
            if (!bySender.has(rule.sender)) bySender.set(rule.sender, []);
            bySender.get(rule.sender).push({ field: rule.field, pattern: pattern });
        } catch (_) {
            invalid.push(index + 1);
        }
    }
    return { bySender: bySender, invalid: invalid };
}

function customGmailCode(message, rules) {
    const from = (message.from || '').trim();
    const mailbox = from.match(/<([^<>]+)>$/);
    const sender = (mailbox ? mailbox[1] : from).trim().toLowerCase();
    const matches = new Set();
    for (const rule of rules.get(sender) || []) {
        for (const match of (message[rule.field] || '').matchAll(rule.pattern)) {
            const code = (match[1] || '').trim();
            if (!code) continue;
            matches.add(code);
            if (matches.size > 1) return '';
        }
    }
    // An empty string suppresses ambiguous matches. Undefined lets the default detector run.
    return matches.values().next().value;
}

function codes() {
    const now = Date.now();
    const accounts = readAccounts();
    const gog = accounts.length ? gogPath() : '';
    const candidates = [];
    const notices = [];
    const rules = readGmailRules(gmailRulesText());
    if (rules.invalid.length) {
        notices.push({
            title: 'Invalid Gmail custom rules',
            subtitle: 'Check lines ' + rules.invalid.join(', ') + ' under Extraction Rules in vc_gmail',
            valid: false
        });
    }
    const query = 'in:inbox after:' + Math.floor((now - gmailWindow) / 1000);
    const mail = [];
    let hasWorkingSource = false;
    function gmailUnavailable(account) {
        notices.push({
            title: 'Gmail unavailable',
            subtitle: account ? account + ' · Use vc_gmail to reconnect if needed' : 'Use vc_gmail to reconnect if needed',
            valid: false
        });
    }
    if (!gog && accounts.length) gmailUnavailable();
    for (const entry of gog ? accounts : []) {
        try {
            const command = start(gog, [
                '--client', entry.client, '--account', entry.account, '--readonly', '--no-input', '--json',
                'gmail', 'messages', 'search', '--max', '12', '--include-body', '--sanitize-content', '--', query
            ], 5);
            mail.push({ account: entry.account, command: command });
        } catch (_) {
            gmailUnavailable(entry.account);
        }
    }
    try {
        const sms = smsCandidate(now);
        if (sms) candidates.push(sms);
        hasWorkingSource = true;
    } catch (_) {
        notices.push({ title: 'SMS unavailable', subtitle: 'Check Full Disk Access for Alfred', valid: false });
    }
    for (const lookup of mail) {
        try {
            const messages = jsonRows(lookup.command, 'messages');
            hasWorkingSource = true;
            for (const message of messages) {
                const received = Date.parse(message.internalDateIso);
                if (!(received >= now - gmailWindow)) continue;
                const customCode = customGmailCode(message, rules.bySender);
                const code = customCode === undefined ? gmailCode(message.subject, message.body) : customCode;
                if (code) {
                    const sender = (message.from || '').replace(/\s+/g, ' ').trim().slice(0, 100);
                    const source = ['Gmail'];
                    if (accounts.length > 1) source.push(lookup.account);
                    if (sender) source.push(sender);
                    candidates.push({ code: code, source: source.join(' · '), received: received });
                }
            }
        } catch (_) {
            gmailUnavailable(lookup.account);
        }
    }
    candidates.sort(function (a, b) { return b.received - a.received; });
    const seen = new Set();
    const items = [];
    for (const candidate of candidates) {
        if (seen.has(candidate.code)) continue;
        seen.add(candidate.code);
        items.push({ title: candidate.code, subtitle: candidate.source, arg: candidate.code });
    }
    const output = {
        items: items.concat(notices),
        skipknowledge: true
    };
    if (!items.length) {
        if (!notices.length) output.items.push({ title: 'Waiting for a verification code…', valid: false });
        if (hasWorkingSource) output.rerun = gog ? 5 : 1;
    }
    return JSON.stringify(output);
}

function authorizeGmail(address, credentials) {
    const gog = gogPath();
    if (!gog) throw Error('Install gog first with brew install gogcli.');
    const account = address.trim().toLowerCase();
    if (!validAccount(account)) throw Error('Enter a complete Gmail address.');
    const existing = readAccounts().find(function (entry) { return entry.account === account; });
    const client = existing ? existing.client : clientFor(account);
    const clients = jsonRows(start(gog, ['--no-input', '--json', 'auth', 'credentials', 'list']), 'clients');
    const savedClient = clients.some(function (entry) { return entry.client === client; });
    if (!existing || !savedClient) {
        if (!credentials) throw Error('Choose the Desktop OAuth JSON for this Gmail account.');
        const result = finish(start(gog, ['--client', client, 'auth', 'credentials', credentials]));
        if (!result.ok) throw Error('The OAuth JSON could not be imported. Choose the Desktop app client JSON from Google Cloud.');
    }
    const authorization = finish(start(gog, [
        '--client', client, 'auth', 'add', account, '--services', 'gmail',
        '--gmail-scope', 'readonly', '--force-consent', '--no-include-granted-scopes'
    ], 300));
    if (!authorization.ok) throw Error('Google authorization did not finish. Sign in with the account that created the OAuth client.');
    const updated = readAccounts().filter(function (entry) { return entry.account !== account; });
    updated.push({ account: account, client: client });
    writeSettings(accountsFile, JSON.stringify(updated));
    return account;
}

function accountFields(selected) {
    const accounts = readAccounts();
    const items = [{ text: 'Add a Gmail account…', value: 'new' }].concat(accounts.map(function (entry) {
        return { text: entry.account, value: entry.account };
    }));
    return {
        account_picker: { items: items, selected: selected },
        account_email: { text: selected === 'new' ? '' : selected },
        credential_name: { text: 'Choose the OAuth JSON for a new account.' }
    };
}

function ruleFields(lines, selected) {
    const items = [{ text: 'New rule…', value: 'new' }];
    for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        const rule = gmailRuleParts(line);
        const title = rule ? rule.sender + ' · ' + rule.field + ' · ' + rule.source : 'Invalid rule on line ' + (index + 1);
        items.push({ text: title, value: String(index) });
    }
    const raw = lines[Number(selected)] || '';
    const rule = gmailRuleParts(raw);
    return {
        rule_picker: { items: items, selected: selected },
        rule_sender: { text: rule ? rule.sender : '' },
        rule_field: { selected: rule ? rule.field : 'body' },
        rule_pattern: { text: rule ? rule.source : raw },
        rule_sample: { text: '' },
        delete_rule: { enabled: selected !== 'new' },
        rule_status: { text: '' }
    };
}

function saveOrTestRule(args, lines) {
    const [operation, selected, sender, field, source, sample] = args;
    const line = sender.trim() + ' ' + field + ' ' + source.trim();
    if (/[\r\n]/.test(line)) throw Error('Put the expression on one line.');
    const rule = gmailRuleParts(line);
    if (!rule) throw Error('Enter a sender email, choose Subject or Body, and enter a regular expression.');
    gmailRulePattern(rule.source);
    const index = selected === 'new' ? lines.length : Number(selected);
    if (selected !== 'new' && !lines[index]) throw Error('Select a saved rule first.');
    lines[index] = line;
    if (operation === 'save-rule') {
        writeSettings(rulesFile, lines.join('\n'));
        const fields = ruleFields(lines, String(index));
        delete fields.rule_sample;
        fields.rule_status.text = 'Rule saved.';
        return fields;
    }
    const rules = readGmailRules(lines.join('\n'));
    const message = { from: rule.sender, [rule.field]: sample || '' };
    const result = customGmailCode(message, rules.bySender);
    let status = 'No match. In Gmail, built-in detection would run.';
    if (result === '') status = 'Multiple different codes matched. This email would be skipped.';
    if (result) status = 'Captured code: ' + result;
    return { rule_status: { text: status } };
}

function gmailSettings(args) {
    const [operation, selected, credentials] = args;
    const lines = gmailRulesText().split(/\r?\n/).filter(function (line) { return line.trim(); });
    let fields;
    let variables;
    try {
        switch (operation) {
        case 'load': {
            const first = readAccounts()[0];
            fields = Object.assign(accountFields(first ? first.account : 'new'), ruleFields(lines, 'new'));
            break;
        }
        case 'select-account':
            fields = accountFields(selected || 'new');
            fields.account_status = { text: '' };
            variables = { oauth_json: '' };
            break;
        case 'selected-json':
            fields = { credential_name: { text: selected.split('/').pop() || 'No JSON selected.' } };
            break;
        case 'authorize': {
            const account = authorizeGmail(selected, credentials);
            fields = accountFields(account);
            fields.account_status = { text: 'Gmail connected.' };
            variables = { oauth_json: '' };
            break;
        }
        case 'select-rule':
            fields = ruleFields(lines, selected || 'new');
            break;
        case 'delete-rule':
            if (selected === 'new' || !lines[Number(selected)]) throw Error('Select a saved rule first.');
            lines.splice(Number(selected), 1);
            writeSettings(rulesFile, lines.join('\n'));
            fields = ruleFields(lines, 'new');
            fields.rule_status.text = 'Rule deleted.';
            break;
        case 'save-rule':
        case 'test-rule':
            fields = saveOrTestRule(args, lines);
            break;
        default:
            throw Error('Unknown Gmail settings action.');
        }
    } catch (error) {
        fields = { [operation === 'authorize' ? 'account_status' : 'rule_status']: { text: error.message } };
    }
    if (operation === 'authorize') fields.authorize_button = { enabled: true };
    return JSON.stringify({ variables: variables, update: { ids: fields } });
}

function run(args) {
    if (args[0] === 'settings') return gmailSettings(args.slice(1));
    if (args[0] === 'prepare-settings') {
        const legacy = env('gmail_custom_rules');
        if (legacy && !files.fileExistsAtPath(rulesFile)) writeSettings(rulesFile, legacy);
        return '';
    }
    if (env('alfred_workflow_keyword') === 'vc_gmail') {
        return JSON.stringify({
            items: [{
                title: 'Gmail Settings',
                subtitle: 'Manage accounts and test extraction rules',
                arg: 'manage_gmail',
                variables: { vc_action: 'manage_gmail' }
            }]
        });
    }
    return codes();
}
