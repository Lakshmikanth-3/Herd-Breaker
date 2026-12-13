// Public chain data of the live pools, so the MCP server works with no setup.
// Same content as ../frontend/public/deployment.preprod.json.
import type { PoolDeployment } from "./herd.js";
import type { SettingsDeployment } from "./settings.js";

export type Deployment = { settings: SettingsDeployment; pool: PoolDeployment };

export const PREPROD: Deployment = {
  "settings": {
    "seedUtxo": {
      "txHash": "5a7f7209bd1b7cdb040712ee5ac2b9803cdf43ea6df16db7b1c43499da0f0ae7",
      "outputIndex": 0
    },
    "authKeyHash": "378e2dbfeb7046fb5a72cda7baf2d98b6f64c9f2ee8bd19e1b677b12",
    "applyDelay": 0
  },
  "pool": {
    "seed": {
      "txHash": "0fa3e40f6d6ac8732215550610ba33816902c20d66870cb96c15496272ad191c",
      "outputIndex": 0
    },
    "settings": {
      "policyId": "2a0e7ee4fb4ea11ea034f36a948f0a55c2da19184eb7d7a8cc10b5e1",
      "tokenName": "73657474696e6773",
      "address": "addr_test1wq4qulhyld82z84qxnek49y0pf2u9kserp8t04agesgttcg6uaejq"
    },
    "assetA": {
      "policy": "",
      "name": ""
    },
    "assetB": {
      "policy": "b554d5464a7892412378e33790c3bbb9fb9f16d6bdd7c18da92b5242",
      "name": "5553444d"
    }
  }
};
