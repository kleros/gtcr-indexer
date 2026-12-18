import { chain, resetChain, Serve } from "./helpers/chain";
import { expect } from "chai";
import { dirname } from "path";
import { keccak256, toBytes } from "viem";
import { fetchEvidenceData } from "../src/utils/ipfs/fetchEvidenceData";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";
import { fetchRegistryMetadata } from "../src/utils/ipfs/fetchRegistryMetadata";
import { runEffect } from "./helpers/effects";
import {
  emptyList,
  indexedItem,
  LightList,
} from "./helpers/lightList";
import { realWait, restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const Logging = require(
  require.resolve("envio/src/Logging.res.js", {
    paths: [dirname(require.resolve("generated"))],
  })
);

const itemID = "0x" + "ab".repeat(32);

const column = (label: string) => ({
  label,
  description: `About ${label}`,
  type: "text",
  isIdentifier: false,
});

const definedFieldsOf = (output: unknown) => JSON.parse(JSON.stringify(output));

describe("Unusual files", () => {
  beforeEach(() => {
    resetChain();
    speedUpRetryWaits();
  });

  afterEach(restoreWaits);

  const indexItem = async (file: unknown) => {
    chain.files["item.json"] = file;
    const list = new LightList().addItemDirectly(itemID);
    return (await emptyList()).processEvents(list.mine());
  };

  const propsOf = async (file: unknown) =>
    (await indexItem(file)).entities.ItemProp.getAll();

  it("keep all fields when a column has an unusable property", async () => {
    const props = await propsOf({
      columns: [
        null,
        { ...column("Name"), isIdentifier: true },
        { ...column("Site"), description: null, isIdentifier: "yes" },
        { ...column("Logo"), type: 5 },
      ],
      values: { Name: "X", Site: "Y", Logo: "Z" },
    });

    expect(
      props.map(({ label, value, description, itemType, isIdentifier }) => ({
        label,
        value,
        description,
        itemType,
        isIdentifier,
      }))
    ).to.have.deep.members([
      {
        label: "-",
        value: "-",
        description: "-",
        itemType: "-",
        isIdentifier: false,
      },
      {
        label: "Name",
        value: "X",
        description: "About Name",
        itemType: "text",
        isIdentifier: true,
      },
      {
        label: "Site",
        value: "Y",
        description: "-",
        itemType: "text",
        isIdentifier: false,
      },
      {
        label: "Logo",
        value: "Z",
        description: "About Logo",
        itemType: "5",
        isIdentifier: false,
      },
    ]);
  });

  it("are used without values, but not without columns", async () => {
    chain.files["item.json"] = { columns: [] };
    expect(
      (await runEffect(fetchItemData, { ipfsHash: "item.json" })).output
    ).to.deep.equal({ columns: [], values: undefined });

    for (const file of [{ values: {} }, "text"]) {
      chain.files["item.json"] = file;

      expect(
        await runEffect(fetchItemData, { ipfsHash: "item.json" })
      ).to.deep.equal({ output: undefined, cached: false });
    }
  });

  it("keep a long label apart from a label that equals its hash", async () => {
    const long = "a".repeat(3_000);
    const labels = [long, keccak256(toBytes(long))];

    const props = await propsOf({ columns: labels.map(column), values: {} });

    expect(props.map(({ label }) => label)).to.have.members(labels);
  });

  const sendJson =
    (body: string): Serve =>
    (res) => {
      res.setHeader("content-type", "application/json");
      res.end(body);
    };

  const nested = "[".repeat(200_000) + "]".repeat(200_000);

  it("keep the other fields when one value is nested very deeply", async () => {
    const columns = JSON.stringify(
      ["Name", "Extra"].map((label) => ({ ...column(label), isIdentifier: true }))
    );
    const db = await indexItem(
      sendJson(`{"columns":${columns},"values":{"Name":"X","Extra":${nested}}}`)
    );

    expect(
      db.entities.ItemProp.getAll().map(({ label, value }) => [label, value])
    ).to.have.deep.members([
      ["Name", "X"],
      ["Extra", "-"],
    ]);
    expect(indexedItem(db, itemID)).to.include({ key0: "X", key1: "-" });
  });

  it("keep the other fields at any depth when the logger prints info", async () => {
    const logger = Logging.getLogger();
    const print = console.log;
    Logging.setLogger(
      Logging.makeLogger("console-pretty", "", "info", "info")
    );
    console.log = () => {};
    try {
      for (const depth of [10, 1_000, 1_500, 3_000, 10_000]) {
        const extra = "[".repeat(depth) + "]".repeat(depth);
        const columns = JSON.stringify(["Name", "Extra"].map(column));
        const props = await propsOf(
          sendJson(
            `{"columns":${columns},"values":{"Name":"X","Extra":${extra}}}`
          )
        );

        expect(
          props.map(({ label, value }) => [label, value]),
          `depth ${depth}`
        ).to.have.deep.members([
          ["Name", "X"],
          ["Extra", "-"],
        ]);
      }
    } finally {
      console.log = print;
      Logging.setLogger(logger);
    }
  });

  it("are not used when the whole file or its columns are nested very deeply", async () => {
    for (const body of [
      nested,
      `{"columns":${nested},"values":${nested}}`,
      `{"columns":{"Deep":${nested}},"values":{}}`,
    ]) {
      chain.files["item.json"] = sendJson(body);

      const { output } = await runEffect(fetchItemData, {
        ipfsHash: "item.json",
      });

      expect(output?.values ?? {}).to.deep.equal({});
    }
  });

  it("keep the text of a deeply nested evidence or registry file", async () => {
    chain.files["evidence.json"] = sendJson(
      `{"title":"Proof","description":${nested}}`
    );
    chain.files["registry.json"] = sendJson(
      `{"other":${nested},"metadata":{"tcrTitle":"Tokens","itemName":${nested}}}`
    );

    const evidence = await runEffect(fetchEvidenceData, {
      ipfsHash: "evidence.json",
    });
    const registry = await runEffect(fetchRegistryMetadata, {
      ipfsHash: "registry.json",
    });

    expect(definedFieldsOf(evidence.output)).to.deep.equal({ title: "Proof" });
    expect(definedFieldsOf(registry.output)).to.deep.equal({
      metadata: { tcrTitle: "Tokens" },
    });
  });

  it("give an output that reads back the same from JSON", async () => {
    chain.files["item.json"] = sendJson(
      `{"columns":[],"values":{"Small":1.5,"Large":1e999,"Negative":-1e999}}`
    );

    const { output } = await runEffect(fetchItemData, {
      ipfsHash: "item.json",
    });

    expect(output).to.deep.equal({ columns: [], values: { Small: 1.5 } });
    expect(JSON.parse(JSON.stringify(output))).to.deep.equal(output);
  });

  it("keep the field whose name needs no change when two names become equal", async () => {
    for (const body of [
      `{"columns":[],"values":{"Name":"X","Na\\u0000me":"Y"}}`,
      `{"columns":[],"values":{"Na\\u0000me":"Y","Name":"X"}}`,
    ]) {
      chain.files["item.json"] = sendJson(body);

      const { output } = await runEffect(fetchItemData, {
        ipfsHash: "item.json",
      });

      expect(output?.values).to.deep.equal({ Name: "X" });
    }
  });

  it("change only the unusable fields of a registry", async () => {
    chain.files["registry.json"] = {
      metadata: {
        tcrTitle: "Tokens",
        itemName: "Token",
        itemNamePlural: null,
        description: ["A list"],
        isTCRofTcrs: true,
        relTcrDisabled: "true",
      },
    };

    const { output, cached } = await runEffect(fetchRegistryMetadata, {
      ipfsHash: "registry.json",
    });

    expect(definedFieldsOf(output)).to.deep.equal({
      metadata: { tcrTitle: "Tokens", itemName: "Token", isTCRofTcrs: true },
    });
    expect(cached).to.equal(true);
  });

  it("get the full time limit after they wait for a free download", async function () {
    this.timeout(90_000);
    const file = { columns: [], values: {} };
    const serveAfter =
      (ms: number): Serve =>
      async (res) => {
        await realWait(ms);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(file));
      };
    for (let i = 0; i < 100; i++) chain.files[`${i}.json`] = serveAfter(12_000);
    let downloads = 0;
    chain.files["waiting.json"] = ((res, gateway) => {
      downloads++;
      serveAfter(10_000)(res, gateway);
    }) satisfies Serve;

    const names = [...Object.keys(chain.files)];
    const loaded = await Promise.all(
      names.map((ipfsHash) => runEffect(fetchItemData, { ipfsHash }))
    );

    expect(loaded.map(({ output }) => output)).to.deep.equal(
      names.map(() => file)
    );
    expect(downloads).to.equal(1);
  });
});
