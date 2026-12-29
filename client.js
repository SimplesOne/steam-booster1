const fs = require('fs');
const path = require('path');
const SteamUser = require('steam-user');
const SteamTotp = require('steam-totp');
const readlineSync = require('readline-sync');

const TOKEN_FILE = path.join(__dirname, 'temp', 'refresh-token.txt');
const CHECK_EVERY = 10 * 60 * 1000;
const RETRY_AFTER = 30 * 60 * 1000;

const bots = {};

bots.newBot = function(config) {
	const bot = new SteamUser({ dataDirectory: './temp', renewRefreshTokens: true });

	// USERNAME is already set by some operating systems, so prefer STEAM_USERNAME
	bot.username = process.env.STEAM_USERNAME || process.env.USERNAME;
	bot.password = process.env.STEAM_PASSWORD || process.env.PASSWORD;
	bot.sharedSecret = process.env.SHAREDSECRET;
	bot.games = [...new Set(config.games)].slice(0, 32); // Steam allows 32 at once

	let retryTimer = null;
	let downSince = Date.now();
	let alerted = false;

	const log = (msg) => console.log(`[${new Date().toISOString()}] [${bot.username}] ${msg}`);

	// Optional: set ALERT_WEBHOOK to a Discord webhook URL to be told when idling stops
	const alert = (msg) => {
		log(msg);
		if (!process.env.ALERT_WEBHOOK) return;
		fetch(process.env.ALERT_WEBHOOK, {
			method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ content: `Steam booster: ${msg}` })
		}).catch((e) => log('Alert failed: ' + e.message));
	};

	const readToken = () => {
		try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (e) { return null; }
	};

	const idle = () => {
		bot.setPersona(SteamUser.EPersonaState.Online);
		bot.gamesPlayed(bot.games);
	};

	bot.doLogin = function() {
		if (bot.steamID) return;
		const refreshToken = readToken();
		log(refreshToken ? 'Logging in with saved token' : 'Logging in with password');
		bot.logOn(refreshToken ? { refreshToken } : { accountName: bot.username, password: bot.password });
	};

	const scheduleRetry = () => {
		if (retryTimer) return;
		retryTimer = setTimeout(() => { retryTimer = null; bot.doLogin(); }, RETRY_AFTER);
	};

	bot.on('refreshToken', (token) => {
		fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
		fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 });
	});

	bot.on('loggedOn', () => {
		log(`Logged in, idling ${bot.games.length} games`);
		downSince = null;
		if (alerted) alert('Back online');
		alerted = false;
		idle();
	});

	bot.on('playingState', (blocked) => {
		if (blocked) log('Paused: this account is playing somewhere else');
		else if (bot.steamID) idle();
	});

		bot.on('disconnected', (eresult, msg) => {
			downSince = downSince || Date.now();
			log(`Disconnected (${eresult} ${msg || ''}), reconnecting`);
		});

		bot.on('error', (e) => {
			downSince = downSince || Date.now();
			alerted = true;
			alert(`Error: ${e.message}. Retrying in 30 minutes`);
			const badToken = [SteamUser.EResult.InvalidPassword, SteamUser.EResult.AccessDenied, SteamUser.EResult.Expired];
			if (badToken.includes(e.eresult)) fs.rmSync(TOKEN_FILE, { force: true });
			scheduleRetry();
		});

		bot.on('steamGuard', (domain, callback) => {
			if (bot.sharedSecret) return callback(SteamTotp.generateAuthCode(bot.sharedSecret));
			if (!process.stdin.isTTY) {
				// Waiting for input here would freeze the whole process
				alert('Steam Guard code needed. Run "npm start" in a terminal once, or set SHAREDSECRET');
				process.exit(1);
			}
			callback(readlineSync.question(`Steam Guard${domain ? '' : ' App'} code: `));
		});

		// Re-assert online status, and catch the case where the bot stays down
		setInterval(() => {
			if (bot.steamID) {
				if (!(bot.playingState && bot.playingState.blocked)) idle();
			} else if (downSince && Date.now() - downSince > CHECK_EVERY) {
				if (!alerted) alert('Offline for over 10 minutes');
				alerted = true;
				scheduleRetry();
			}
		}, CHECK_EVERY);

		return bot;
};

module.exports = bots;
