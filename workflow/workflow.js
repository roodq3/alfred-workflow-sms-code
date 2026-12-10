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

function readFile(path) {
    const data = $.NSData.dataWithContentsOfFile(path);
    return data.isNil() ? '' : text(data) || '';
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

function readGmailRules(value) {
    const bySender = new Map();
    const invalid = [];
    const lines = (value || '').split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        const parts = line.trim().match(/^([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)[ \t]+(subject|body)[ \t]+(.+)$/i);
        if (!parts) {
            invalid.push(index + 1);
            continue;
        }
        const sender = parts[1].toLowerCase();
        const field = parts[2].toLowerCase();
        const source = parts[3];
        try {
            const pattern = new RegExp(source, 'gm');
            // The empty alternative reveals the number of captures without needing a sample.
            if (new RegExp('(?:' + source + ')|', 'm').exec('').length < 2) {
                invalid.push(index + 1);
                continue;
            }
            if (!bySender.has(sender)) bySender.set(sender, []);
            bySender.get(sender).push({ field: field, pattern: pattern });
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
    const rules = readGmailRules(env('gmail_custom_rules'));
    if (rules.invalid.length) {
        notices.push({
            title: 'Invalid Gmail custom rules',
            subtitle: 'Check lines ' + rules.invalid.join(', ') + ' in Configure Workflow',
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

function setup() {
    const app = Application.currentApplication();
    app.includeStandardAdditions = true;
    const gog = gogPath();
    if (!gog) {
        app.displayAlert('Install gog first', { message: 'Run brew install gogcli, then use vc_gmail again.' });
        return;
    }
    try {
        const accounts = readAccounts();
        const add = 'Add a Gmail account…';
        let account;
        if (accounts.length) {
            const choice = app.chooseFromList([add].concat(accounts.map(function (entry) {
                return entry.account;
            })), {
                withTitle: 'Gmail accounts',
                withPrompt: 'Add an account or choose an existing account to reauthorize.',
                defaultItems: [add]
            });
            if (!choice) return;
            account = choice[0];
        }
        if (!account || account === add) {
            const reply = app.displayDialog('Enter the Gmail address you want Alfred to check.', {
                withTitle: 'Add Gmail account',
                defaultAnswer: '',
                buttons: ['Cancel', 'Continue'],
                cancelButton: 'Cancel',
                defaultButton: 'Continue'
            });
            account = reply.textReturned.trim().toLowerCase();
        }
        if (!validAccount(account)) {
            throw Error('Enter a complete Gmail address, then run vc_gmail again.');
        }
        const existing = accounts.find(function (entry) { return entry.account === account; });
        const client = existing ? existing.client : clientFor(account);
        const clients = jsonRows(start(gog, ['--no-input', '--json', 'auth', 'credentials', 'list']), 'clients');
        if (!existing || !clients.some(function (entry) { return entry.client === client; })) {
            const choice = app.displayDialog('Choose the Desktop OAuth JSON for ' + account +
                '. In Google Personal mode, each Gmail account uses its own OAuth client.', {
                withTitle: 'Set up Gmail',
                buttons: ['Cancel', 'Open Google Cloud', 'Choose JSON'],
                cancelButton: 'Cancel',
                defaultButton: 'Choose JSON'
            });
            if (choice.buttonReturned === 'Open Google Cloud') {
                finish(start('/usr/bin/open', ['https://console.cloud.google.com/auth/overview/personal']));
                return;
            }
            const credentials = app.chooseFile({ withPrompt: 'Choose the downloaded Desktop OAuth client JSON' });
            const result = finish(start(gog, ['--client', client, 'auth', 'credentials', String(credentials)]));
            if (!result.ok) throw Error('The OAuth JSON could not be imported. Choose the Desktop app client JSON from Google Cloud.');
        }
        const authorization = finish(start(gog, [
            '--client', client, 'auth', 'add', account, '--services', 'gmail',
            '--gmail-scope', 'readonly', '--force-consent', '--no-include-granted-scopes'
        ], 300));
        if (!authorization.ok) {
            throw Error('Google authorization did not finish. Run vc_gmail to try again with the account that created the OAuth client.');
        }
        const folderReady = files.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
            dataDirectory, true, $({ NSFilePosixPermissions: 448 }), null
        );
        const updated = readAccounts().filter(function (entry) { return entry.account !== account; });
        updated.push({ account: account, client: client });
        const saved = folderReady && $(JSON.stringify(updated)).writeToFileAtomicallyEncodingError(
            accountsFile, true, $.NSUTF8StringEncoding, null
        );
        if (!saved) throw Error('The Gmail account could not be saved in the Alfred workflow data folder.');
        app.displayAlert('Gmail connected', { message: account + ' · Use sms to check verification codes.' });
    } catch (error) {
        if (error.errorNumber !== -128) {
            app.displayAlert('Gmail setup incomplete', { message: error.message });
        }
    }
}

function run(args) {
    if (args[0] === 'setup') return setup();
    if (env('alfred_workflow_keyword') === 'vc_gmail') {
        return JSON.stringify({
            items: [{
                title: 'Manage Gmail Accounts',
                subtitle: 'Add a Gmail account or renew read-only access',
                arg: 'manage_gmail',
                variables: { vc_action: 'manage_gmail' }
            }]
        });
    }
    return codes();
}
