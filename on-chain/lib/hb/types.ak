use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}

/// A token: policy id + asset name. ADA is `Asset { policy: "", name: "" }`.
pub type Asset {
  policy: PolicyId,
  name: AssetName,
}

pub type Side {
  /// Give `amount_in` of asset A, receive asset B.
  SellA
  /// Give `amount_in` of asset B, receive asset A.
  BuyA
}

/// An order waiting at the order script for the next batch.
pub type OrderDatum {
  /// Key that may cancel the order.
  owner: VerificationKeyHash,
  /// Where the payout (or refund on Expire) goes.
  owner_addr: Address,
  side: Side,
  /// Amount of the input asset (A for SellA, B for BuyA), not counting the
  /// min-ADA and clearer fee the UTxO also carries.
  amount_in: Int,
  /// Least the owner accepts of the output asset.
  min_out: Int,
  /// POSIX ms the order was placed. Clearers fill oldest first; advisory.
  submitted_at: Int,
  /// POSIX ms after which the order can't be filled and anyone may refund it.
  deadline: Int,
}

pub type OrderRedeemer {
  Fill
  Cancel
  Expire
}

/// The pool's state. Pool id = the pool script hash (it is also the NFT and
/// LP-token policy), so one deployment holds one pool.
pub type PoolDatum {
  asset_a: Asset,
  asset_b: Asset,
  /// The order script bound to this pool (parameterised by the pool hash).
  order_hash: ScriptHash,
  /// Reference price (B per A) the breaker measures moves against: the pool
  /// spot price after the previous batch.
  p_ref_num: Int,
  p_ref_den: Int,
  /// Upper validity bound of the last batch (POSIX ms): a time the chain had
  /// not passed yet, so the next window can't start before this batch landed.
  last_clear: Int,
  /// No batch may clear before this (POSIX ms; 0 if none).
  cooldown_until: Int,
  /// LP tokens in circulation.
  lp_supply: Int,
}

pub type PoolRedeemer {
  /// Clear a batch at the uniform price `p_num / p_den` (B per A).
  Clear { p_num: Int, p_den: Int }
  Deposit
  Withdraw
}

pub type PoolMint {
  /// One-shot: create the pool (mints the pool NFT and the first LP tokens).
  Create
  /// Mint or burn LP tokens alongside a Deposit / Withdraw of the pool.
  Lp
}

pub const pool_nft_name: AssetName = "HB_POOL"

pub const lp_token_name: AssetName = "HB_LP"

/// Max length of a batch's validity range. The next window counts from the
/// upper bound, so this limits how far a clearer can push it back.
pub const max_validity_ms = 120_000
