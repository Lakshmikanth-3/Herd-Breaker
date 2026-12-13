use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

// Herd Breaker reads its parameters from a contracts-library Settings UTxO
// (the `settings_typed` variant). Its `current` value must be shaped
// `Constr(0, [_])`, so every parameter is wrapped in one `params` field.
// Changes go through the library's propose/apply flow with a delay, so a
// pool's rules can't be changed in the same block they are used.

pub type HerdParams {
  /// Stops new batches from clearing. Cancel and Expire always work.
  pause_orders: Bool,
  /// Swap fee in basis points, charged on what the pool receives net.
  fee_bps: Int,
  /// Minimum time between two batches (POSIX ms).
  window_ms: Int,
  /// Breaker: most the pool price may move in one batch (bps).
  max_batch_move_bps: Int,
  /// A move at or above this starts a cooldown (bps).
  cap_trigger_bps: Int,
  /// Speed bump after a capped batch (ms).
  cooldown_ms: Int,
  /// Optimality tolerance for the clearing price (bps).
  price_tick_bps: Int,
  /// Lovelace each order pays the clearer.
  clearer_fee_lovelace: Int,
  /// Most orders one batch may hold (execution budget).
  max_orders_per_batch: Int,
}

pub type HerdSettings {
  params: HerdParams,
}

/// Hard limits on the parameters. Whoever holds the Settings key can tune the
/// pool inside them, but can't set values that take funds (a negative fee, a
/// clearer fee that eats payouts) or that switch the breaker off.
pub fn within_limits(p: HerdParams) -> Bool {
  and {
    p.fee_bps >= 0,
    p.fee_bps <= max_fee_bps,
    p.window_ms >= 0,
    p.window_ms <= p.cooldown_ms,
    p.cooldown_ms <= max_cooldown_ms,
    p.cap_trigger_bps > 0,
    p.cap_trigger_bps <= p.max_batch_move_bps,
    p.max_batch_move_bps <= max_move_bps,
    p.price_tick_bps > 0,
    p.price_tick_bps <= max_tick_bps,
    p.clearer_fee_lovelace >= 0,
    p.clearer_fee_lovelace <= max_clearer_fee_lovelace,
    p.max_orders_per_batch >= 1,
  }
}

/// 3%
pub const max_fee_bps = 300

/// 10% per batch
pub const max_move_bps = 1_000

/// 0.5%
pub const max_tick_bps = 50

/// 0.5 ADA per order: less than the 2 ADA every order carries on top.
pub const max_clearer_fee_lovelace = 500_000

/// One day
pub const max_cooldown_ms = 86_400_000

/// Read the parameters from the reference input holding the settings NFT.
/// `settings_policy` / `settings_token_name` must come from validator
/// parameters, never from a datum or redeemer.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> HerdParams {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: HerdSettings = datum.current
  settings.params
}
