// Vercel serverless function to get casino leaderboard data from Supabase.
// The legacy response remains unchanged unless includeGames=all is requested.

const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY;
const PAGE_SIZE = 1000;
const TOKEN_DECIMALS = 6;

if (!supabaseUrl || !supabaseServiceKey) {
    console.error('Supabase credentials not configured');
}

const supabase = supabaseUrl && supabaseServiceKey
    ? createClient(supabaseUrl, supabaseServiceKey)
    : null;

function safeCount(value) {
    const count = Number(value || 0);
    if (!Number.isSafeInteger(count) || count < 0) {
        throw new Error('Casino leaderboard contains an invalid game count');
    }
    return count;
}

function safeRawAmount(value) {
    const raw = String(value || 0);
    if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
        throw new Error('Casino leaderboard contains an invalid XMA total');
    }
    return BigInt(raw);
}

function shortWallet(walletAddress) {
    return walletAddress.slice(0, 4) + '...' + walletAddress.slice(-4);
}

async function loadAllGameRows(table) {
    const rows = [];
    let offset = 0;
    while (true) {
        const { data, error } = await supabase
            .from(table)
            .select('wallet_address, total_spins, total_wins, total_won, total_wagered, created_at')
            .gt('total_spins', 0)
            .order('wallet_address', { ascending: true })
            .range(offset, offset + PAGE_SIZE - 1);
        if (error) throw error;
        const page = data || [];
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
        offset += PAGE_SIZE;
    }
}

async function loadAllGameLeaderboard(sortBy, requestedLimit) {
    const [slotsRows, rouletteRows, coinflipRows] = await Promise.all([
        loadAllGameRows('slots_players'),
        loadAllGameRows('roulette_players'),
        loadAllGameRows('coinflip_players'),
    ]);
    const players = new Map();
    const addRows = function (rows, gameName) {
        rows.forEach(function (row) {
            const walletAddress = String(row.wallet_address || '');
            if (!walletAddress) throw new Error('Casino leaderboard contains a player without a wallet');
            let player = players.get(walletAddress);
            if (!player) {
                player = {
                    walletAddress,
                    games: {
                        slots: { spinCount: 0, winCount: 0, xmaWonRaw: 0n },
                        roulette: { spinCount: 0, winCount: 0, xmaWonRaw: 0n },
                        coinflip: { spinCount: 0, winCount: 0, xmaWonRaw: 0n },
                    },
                    totalWageredRaw: 0n,
                    createdAt: row.created_at || null,
                };
                players.set(walletAddress, player);
            }
            const game = player.games[gameName];
            game.spinCount = safeCount(row.total_spins);
            game.winCount = Math.min(game.spinCount, safeCount(row.total_wins));
            game.xmaWonRaw = safeRawAmount(row.total_won);
            player.totalWageredRaw += safeRawAmount(row.total_wagered);
            if (row.created_at && (!player.createdAt || new Date(row.created_at) < new Date(player.createdAt))) {
                player.createdAt = row.created_at;
            }
        });
    };
    addRows(slotsRows, 'slots');
    addRows(rouletteRows, 'roulette');
    addRows(coinflipRows, 'coinflip');

    const leaderboard = Array.from(players.values()).map(function (player) {
        const games = player.games;
        const totalSpins = games.slots.spinCount + games.roulette.spinCount + games.coinflip.spinCount;
        const totalWins = games.slots.winCount + games.roulette.winCount + games.coinflip.winCount;
        const totalWonRaw = games.slots.xmaWonRaw + games.roulette.xmaWonRaw + games.coinflip.xmaWonRaw;
        const totalWageredRaw = player.totalWageredRaw;
        const winRate = totalWageredRaw > 0n
            ? Number(totalWonRaw) / Number(totalWageredRaw) * 100
            : 0;
        return {
            walletAddress: player.walletAddress,
            displayAddress: shortWallet(player.walletAddress),
            totalSpins,
            totalWins,
            totalLosses: Math.max(totalSpins - totalWins, 0),
            winPercentage: totalSpins > 0 ? totalWins / totalSpins * 100 : 0,
            totalWon: Number(totalWonRaw) / Math.pow(10, TOKEN_DECIMALS),
            totalWonRaw: totalWonRaw.toString(),
            totalWagered: Number(totalWageredRaw) / Math.pow(10, TOKEN_DECIMALS),
            winRate,
            createdAt: player.createdAt,
            casinoGames: {
                slots: {
                    spinCount: games.slots.spinCount,
                    winCount: games.slots.winCount,
                    xmaWonRaw: games.slots.xmaWonRaw.toString(),
                },
                roulette: {
                    spinCount: games.roulette.spinCount,
                    winCount: games.roulette.winCount,
                    xmaWonRaw: games.roulette.xmaWonRaw.toString(),
                },
                coinflip: {
                    spinCount: games.coinflip.spinCount,
                    winCount: games.coinflip.winCount,
                    xmaWonRaw: games.coinflip.xmaWonRaw.toString(),
                },
            },
            _sortWonRaw: totalWonRaw,
        };
    });

    if (sortBy === 'spins') leaderboard.sort((a, b) => b.totalSpins - a.totalSpins);
    else if (sortBy === 'won') leaderboard.sort((a, b) => a._sortWonRaw === b._sortWonRaw ? 0 : (a._sortWonRaw > b._sortWonRaw ? -1 : 1));
    else if (sortBy === 'winRate') leaderboard.sort((a, b) => b.winRate - a.winRate);

    const visible = requestedLimit === null ? leaderboard : leaderboard.slice(0, requestedLimit);
    return {
        leaderboard: visible.map(function (player) {
            const { _sortWonRaw, ...publicPlayer } = player;
            return publicPlayer;
        }),
        sortBy,
        totalPlayers: leaderboard.length,
    };
}

async function loadLegacySlotsLeaderboard(sortBy, limit) {
    let query = supabase
        .from('slots_players')
        .select('wallet_address, total_spins, total_won, total_wagered, created_at')
        .gt('total_spins', 0);
    if (sortBy === 'spins') query = query.order('total_spins', { ascending: false });
    else if (sortBy === 'won') query = query.order('total_won', { ascending: false });
    else query = query.order('total_spins', { ascending: false });
    const { data: players, error } = await query.limit(Math.min(limit, 1000));
    if (error) throw error;
    const leaderboard = (players || []).map(function (player) {
        const totalWon = Number(player.total_won || 0) / Math.pow(10, TOKEN_DECIMALS);
        const totalWagered = Number(player.total_wagered || 0) / Math.pow(10, TOKEN_DECIMALS);
        return {
            walletAddress: player.wallet_address,
            displayAddress: shortWallet(player.wallet_address),
            totalSpins: player.total_spins || 0,
            totalWon,
            totalWagered,
            winRate: totalWagered > 0 ? totalWon / totalWagered * 100 : 0,
            createdAt: player.created_at,
        };
    });
    if (sortBy === 'winRate') leaderboard.sort((a, b) => b.winRate - a.winRate);
    return { leaderboard, sortBy, totalPlayers: leaderboard.length };
}

module.exports = async function handler(req, res) {
    const origin = req.headers.origin;
    const allowedOrigins = [
        'https://xapes.vercel.app',
        'http://localhost:8000',
        'http://localhost:3000'
    ];
    if (origin && allowedOrigins.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    if (!supabase) return res.status(500).json({ error: 'Database not configured' });

    try {
        const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'spins';
        if (!['spins', 'won', 'winRate'].includes(sortBy)) {
            return res.status(400).json({ error: 'Invalid sortBy parameter. Must be: spins, won, or winRate' });
        }
        const includeGames = req.query.includeGames === 'all';
        const allRequested = req.query.limit === 'all';
        const parsedLimit = parseInt(String(req.query.limit || ''), 10) || 100;
        const limit = allRequested ? null : Math.min(Math.max(parsedLimit, 1), 1000);
        const result = includeGames
            ? await loadAllGameLeaderboard(sortBy, limit)
            : await loadLegacySlotsLeaderboard(sortBy, limit || 1000);
        return res.status(200).json(result);
    } catch (error) {
        console.error('Leaderboard error:', error);
        return res.status(500).json({ error: 'Failed to load leaderboard' });
    }
};
