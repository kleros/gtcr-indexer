import { chain, resetChain, Serve } from "./helpers/chain";
import { expect } from "chai";
import { keccak256, toBytes } from "viem";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";
import { runEffect } from "./helpers/effects";
import {
  emptyList,
  indexedItem,
  LightList,
  registryID,
} from "./helpers/lightList";
import { realWait, restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const itemID = "0x" + "ab".repeat(32);

const column = (label: string) => ({
  label,
  description: `About ${label}`,
  type: "text",
  isIdentifier: false,
});

describe("Unusual item files", () => {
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
        itemType: "-",
        isIdentifier: false,
      },
    ]);
  });

  it("are not used when the columns or the values are missing", async () => {
    for (const file of [{ columns: [] }, { values: {} }, "text"]) {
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

  it("leave the entry without file data when nested very deeply", async () => {
    const nested = "[".repeat(200_000) + "]".repeat(200_000);
    const db = await indexItem(((res) => {
      res.setHeader("content-type", "application/json");
      res.end(`{"columns":[],"values":{"Deep":${nested}}}`);
    }) satisfies Serve);

    expect(indexedItem(db, itemID)?.status).to.equal("Registered");
    expect(
      db.entities.ItemProp.getAll().filter(
        ({ item_id }) => item_id === `${itemID}@${registryID}`
      )
    ).to.deep.equal([]);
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
    for (let i = 0; i < 100; i++) chain.files[`${i}.json`] = serveAfter(20_000);
    let downloads = 0;
    chain.files["waiting.json"] = ((res, gateway) => {
      downloads++;
      serveAfter(15_000)(res, gateway);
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
