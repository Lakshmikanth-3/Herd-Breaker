// Test fixtures shared by the validator tests.
use cardano/address.{Address, from_script, from_verification_key}
use cardano/assets.{add, from_lovelace}
use cardano/transaction.{InlineDatum, Input, Output, OutputReference}
use contracts_library/settings/types.{SettingsDatum}
use protocol_settings.{HerdParams, HerdSettings}

pub const test_settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_settings_token_name = "settings"

pub const pool_hash =
  #"22222222222222222222222222222222222222222222222222222222"

pub const order_hash =
  #"33333333333333333333333333333333333333333333333333333333"

pub const usdm_policy =
  #"44444444444444444444444444444444444444444444444444444444"

pub const alice = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const bob = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

pub fn alice_addr() -> Address {
  from_verification_key(alice)
}

pub fn bob_addr() -> Address {
  from_verification_key(bob)
}

pub fn pool_addr() -> Address {
  from_script(pool_hash)
}

pub fn order_addr() -> Address {
  from_script(order_hash)
}

pub fn oref(tx: Int, index: Int) -> OutputReference {
  let id = if tx == 0 {
    #"0000000000000000000000000000000000000000000000000000000000000000"
  } else if tx == 1 {
    #"0101010101010101010101010101010101010101010101010101010101010101"
  } else {
    #"0202020202020202020202020202020202020202020202020202020202020202"
  }
  OutputReference { transaction_id: id, output_index: index }
}

pub fn default_params() -> HerdParams {
  HerdParams {
    pause_orders: False,
    fee_bps: 30,
    window_ms: 20_000,
    max_batch_move_bps: 300,
    cap_trigger_bps: 240,
    cooldown_ms: 120_000,
    price_tick_bps: 1,
    clearer_fee_lovelace: 300_000,
    max_orders_per_batch: 20,
  }
}

pub fn settings_input(params: HerdParams) -> Input {
  let current: Data = HerdSettings { params }
  Input {
    output_reference: oref(2, 99),
    output: Output {
      address: from_script(test_settings_policy),
      value: from_lovelace(2_000_000)
        |> add(test_settings_policy, test_settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}
