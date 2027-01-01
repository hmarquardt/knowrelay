-- Additive migration: persistent global paid-inference pause switch.
-- Does not drop, truncate, or alter any existing users, balances, packages, or ledgers.

ALTER TABLE budget_pool ADD COLUMN inference_paused INTEGER NOT NULL DEFAULT 0;
