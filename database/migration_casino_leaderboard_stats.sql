-- Adds accurate win counts to each Xape Casino game and backfills them from finalized history.
-- Apply this migration in Supabase before deploying the updated leaderboard and spin handlers.
BEGIN;

ALTER TABLE public.slots_players
    ADD COLUMN IF NOT EXISTS total_wins BIGINT NOT NULL DEFAULT 0;
ALTER TABLE public.roulette_players
    ADD COLUMN IF NOT EXISTS total_wins BIGINT NOT NULL DEFAULT 0;
ALTER TABLE public.coinflip_players
    ADD COLUMN IF NOT EXISTS total_spins BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS total_wins BIGINT NOT NULL DEFAULT 0;

WITH wins AS (
    SELECT wallet_address, COUNT(*) FILTER (WHERE won_amount > 0)::BIGINT AS total_wins
    FROM public.slots_game_history
    GROUP BY wallet_address
)
UPDATE public.slots_players AS players
SET total_wins = COALESCE(wins.total_wins, 0)
FROM (SELECT wallet_address FROM public.slots_players) AS all_players
LEFT JOIN wins ON wins.wallet_address = all_players.wallet_address
WHERE players.wallet_address = all_players.wallet_address;

WITH wins AS (
    SELECT wallet_address, COUNT(*) FILTER (WHERE won_amount > 0)::BIGINT AS total_wins
    FROM public.roulette_game_history
    GROUP BY wallet_address
)
UPDATE public.roulette_players AS players
SET total_wins = COALESCE(wins.total_wins, 0)
FROM (SELECT wallet_address FROM public.roulette_players) AS all_players
LEFT JOIN wins ON wins.wallet_address = all_players.wallet_address
WHERE players.wallet_address = all_players.wallet_address;

WITH rounds AS (
    SELECT wallet_address,
           COUNT(*)::BIGINT AS total_spins,
           COUNT(*) FILTER (WHERE won_amount > 0)::BIGINT AS total_wins,
           COALESCE(SUM(bet_amount), 0)::BIGINT AS total_wagered
    FROM public.coinflip_rounds
    GROUP BY wallet_address
)
UPDATE public.coinflip_players AS players
SET total_spins = COALESCE(rounds.total_spins, 0),
    total_wins = COALESCE(rounds.total_wins, 0),
    total_wagered = COALESCE(rounds.total_wagered, 0)
FROM (SELECT wallet_address FROM public.coinflip_players) AS all_players
LEFT JOIN rounds ON rounds.wallet_address = all_players.wallet_address
WHERE players.wallet_address = all_players.wallet_address;

COMMIT;
