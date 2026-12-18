import { chain, Gateway, resetChain, Serve } from "./helpers/chain";
import { expect } from "chai";
import { TestHelpers } from "generated";
import { gzipSync } from "zlib";
import { fetchEvidenceData } from "../src/utils/ipfs/fetchEvidenceData";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";
import { fetchRegistryMetadata } from "../src/utils/ipfs/fetchRegistryMetadata";
import { runEffect } from "./helpers/effects";
import {
  Db,
  emptyList,
  Events,
  indexedItem,
  LightList,
  list as listAddress,
  registryID,
} from "./helpers/lightList";
import { seededRandom } from "./helpers/random";
import { realWait, restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const { GeneralizedTCR, LightGeneralizedTCR } = TestHelpers;

const itemID = "0x" + "ab".repeat(32);
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const CJK = "漢字仮名交文日本語中国韓";
const EMOJI = "😀😁😂🤣😃😄😅😆😉😊";
const MB = 1_000_000;
const MIB = 1024 * 1024;

const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");

const column = (label: string) => ({
  label,
  description: `About ${label}`,
  type: "text",
  isIdentifier: false,
});

const itemFile = (values: Record<string, unknown>) => ({
  columns: Object.keys(values).map(column),
  values,
});

describe("Files from IPFS", () => {
  beforeEach(() => {
    resetChain();
    speedUpRetryWaits();
  });

  afterEach(restoreWaits);

  const indexItems = async (
    files: Record<string, string>,
    db?: Db
  ): Promise<Db> => {
    const list = new LightList();
    for (const [id, file] of Object.entries(files)) {
      list.addItemDirectly(id, file);
    }
    return (db ?? (await emptyList())).processEvents(list.mine());
  };

  const indexItem = (file: unknown) => {
    chain.files["item.json"] = file;
    return indexItems({ [itemID]: "item.json" });
  };

  const propsOf = (db: Db, id = itemID) =>
    db.entities.ItemProp.getAll().filter(
      ({ item_id }) => item_id === `${id}@${registryID}`
    );

  const valuesOf = (db: Db, id = itemID) =>
    Object.fromEntries(
      propsOf(db, id).map(({ label, value }) => [label, value])
    );

  describe("A6: the id of an item field", () => {
    const random = seededRandom(6);
    const prefix = `${itemID}@${registryID}@`;

    for (const [name, alphabet] of [
      ["letters", LETTERS],
      ["three-byte characters", CJK],
      ["emoji", EMOJI],
    ]) {
      it(`has at most 2,600 bytes for a label of 3,000 ${name}`, async () => {
        const label = random.text(3_000, alphabet);

        const props = propsOf(await indexItem(itemFile({ [label]: "X" })));

        expect(props).to.have.length(1);
        expect(bytesOf(props[0].id)).to.be.at.most(2_600);
        expect(props[0].label === label).to.equal(true);
        expect(props[0].value).to.equal("X");
      });

      it(`differs for two long labels of ${name} that end differently`, async () => {
        const start = random.text(2_999, alphabet);
        const [first, second] = [...alphabet];
        const labels = [start + first, start + second];

        const props = propsOf(
          await indexItem(itemFile({ [labels[0]]: "1", [labels[1]]: "2" }))
        );

        expect(props).to.have.length(2);
        expect(new Set(props.map(({ label }) => label)).size).to.equal(2);
      });
    }

    for (const label of ["Name", "名前", "a".repeat(200)]) {
      it(`is <item id>@<label> for a label of ${label.length} characters`, async () => {
        const props = propsOf(await indexItem(itemFile({ [label]: "X" })));

        expect(props.map(({ id }) => id)).to.deep.equal([prefix + label]);
      });
    }

    it("is <item id>@<label> for an id of exactly 2,600 bytes", async () => {
      const label = random.text(2_600 - bytesOf(prefix), LETTERS);

      const props = propsOf(await indexItem(itemFile({ [label]: "X" })));

      expect(props.map(({ id }) => id === prefix + label)).to.deep.equal([
        true,
      ]);
    });

    it("stays within 2,600 bytes and unique for labels of any length", async () => {
      for (let i = 0; i < 25; i++) {
        const alphabet = random.pick([LETTERS, CJK, EMOJI]);
        const labels = new Set(
          Array.from({ length: 4 }, () =>
            random.text(random.integer(1, 4_000), alphabet)
          )
        );
        const values = Object.fromEntries([...labels].map((l) => [l, "X"]));

        const props = propsOf(await indexItem(itemFile(values)));

        expect(props, `case ${i}`).to.have.length(labels.size);
        for (const { id, label } of props) {
          expect(bytesOf(id), `case ${i}`).to.be.at.most(2_600);
          expect(labels.has(label), `case ${i}`).to.equal(true);
        }
      }
    });
  });

  describe("A7: text that the database cannot store", () => {
    it("is removed from an item file", async () => {
      chain.files["item.json"] = {
        columns: [
          { ...column("Na\u0000me"), description: "The\ud800 name" },
          column("Ot\ud800her"),
        ],
        values: { "Na\u0000me": "X\u0000Y\ud800Z", "Ot\ud800her": "ok 😀" },
      };

      const { output } = await runEffect(fetchItemData, {
        ipfsHash: "item.json",
      });

      expect(output?.columns[0]).to.include({
        label: "Name",
        description: "The name",
      });
      expect(output?.columns[1]?.label).to.equal("Other");
      expect(output?.values).to.deep.equal({ Name: "XYZ", Other: "ok 😀" });
    });

    it("is removed from an evidence file", async () => {
      chain.files["evidence.json"] = {
        "na\u0000me": "Key with \ud800",
        title: "A\u0000 title\ud800 😀",
        description: "Line\ud800 one",
      };

      const { output } = await runEffect(fetchEvidenceData, {
        ipfsHash: "evidence.json",
      });

      expect(output).to.include({
        name: "Key with ",
        title: "A title 😀",
        description: "Line one",
      });
    });

    it("is removed from a registry file", async () => {
      chain.files["registry.json"] = {
        metadata: {
          "item\ud800Name": "To\u0000ken",
          tcrTitle: "Tok\ud800ens 😀",
          description: "A\u0000 list",
        },
      };

      const { output } = await runEffect(fetchRegistryMetadata, {
        ipfsHash: "registry.json",
      });

      expect(output?.metadata).to.include({
        itemName: "Token",
        tcrTitle: "Tokens 😀",
        description: "A list",
      });
    });

    it("never reaches the output, and all other text stays", async () => {
      const random = seededRandom(7);
      const kept = ["a", "é", "漢", "😀", "\n", '"', "\\", "\\u0000"];
      const removed = ["\u0000", "\ud800", "\udbff", "\udc00", "\udfff"];
      const mixed = () => {
        let dirty = "";
        let clean = "";
        const length = random.integer(1, 20);
        for (let i = 0; i < length; i++) {
          const piece = random.pick(kept);
          dirty += random.pick(removed) + piece;
          clean += piece;
        }
        return { dirty, clean };
      };

      for (let i = 0; i < 50; i++) {
        const [key, value] = [mixed(), mixed()];
        chain.files["item.json"] = {
          columns: [column(key.dirty)],
          values: { [key.dirty]: value.dirty },
        };
        chain.files["evidence.json"] = { title: value.dirty };
        chain.files["registry.json"] = { metadata: { tcrTitle: value.dirty } };

        const item = await runEffect(fetchItemData, { ipfsHash: "item.json" });
        const evidence = await runEffect(fetchEvidenceData, {
          ipfsHash: "evidence.json",
        });
        const registry = await runEffect(fetchRegistryMetadata, {
          ipfsHash: "registry.json",
        });

        expect(item.output?.columns[0]?.label, `case ${i}`).to.equal(key.clean);
        expect(item.output?.values, `case ${i}`).to.deep.equal({
          [key.clean]: value.clean,
        });
        expect(evidence.output?.title, `case ${i}`).to.equal(value.clean);
        expect(registry.output?.metadata?.tcrTitle, `case ${i}`).to.equal(
          value.clean
        );
      }
    });
  });

  describe("A8: one unusable value", () => {
    for (const [name, extra] of [
      ["null", null],
      ["a list", ["a", 1]],
      ["an empty list", []],
      ["an object", { a: 1 }],
    ] as const) {
      it(`leaves the other fields of an item when a value is ${name}`, async () => {
        const db = await indexItem(itemFile({ Name: "X", Extra: extra }));

        expect(valuesOf(db)).to.deep.equal({ Name: "X", Extra: "-" });
      });
    }

    it("does not occur in a normal file, which keeps its shape", async () => {
      const file = itemFile({ Text: "X", Number: 5, Yes: true });
      chain.files["item.json"] = file;

      const { output } = await runEffect(fetchItemData, {
        ipfsHash: "item.json",
      });

      expect(output).to.deep.equal(file);
    });

    it("leaves text, numbers and booleans as they are", async () => {
      const db = await indexItem(
        itemFile({ Text: "X", Number: 5, Yes: true, No: false, Extra: null })
      );

      expect(valuesOf(db)).to.deep.equal({
        Text: "X",
        Number: "5",
        Yes: "true",
        No: "false",
        Extra: "-",
      });
    });

    it("changes only its own field in any mix of values", async () => {
      const random = seededRandom(8);
      for (let i = 0; i < 40; i++) {
        const values: Record<string, unknown> = {};
        const expected: Record<string, string> = {};
        const fields = random.integer(2, 8);
        for (let field = 0; field < fields; field++) {
          const label = `Field ${field}`;
          if (random.chance(0.5)) {
            values[label] = random.pick([null, [], ["a"], {}, { a: null }]);
            expected[label] = "-";
          } else {
            const text = random.text(random.integer(1, 20), LETTERS);
            values[label] = text;
            expected[label] = text;
          }
        }

        const db = await indexItem(itemFile(values));

        expect(valuesOf(db), `case ${i}`).to.deep.equal(expected);
      }
    });

    for (const [name, contract] of [
      ["Light Curate", LightGeneralizedTCR],
      ["Curate Classic", GeneralizedTCR],
    ] as const) {
      for (const field of ["description", "name"]) {
        it(`keeps the title of ${name} evidence whose ${field} is null`, async () => {
          chain.files["evidence.json"] = { title: "Proof", [field]: null };
          const events: Events = [
            contract.Evidence.createMockEvent({
              _evidenceGroupID: 1n,
              _evidence: "/ipfs/evidence.json",
              mockEventData: { chainId: 100, srcAddress: listAddress },
            }),
          ];

          const db = await (await emptyList()).processEvents(events);

          expect(
            db.entities.Evidence.getAll().map(({ title }) => title)
          ).to.deep.equal(["Proof"]);
        });
      }
    }
  });

  describe("A9: the limits of a download", () => {
    const bodyOf = (bytes: number, name = "X") => {
      const empty = JSON.stringify(itemFile({ Name: name, Pad: "" }));
      return JSON.stringify(
        itemFile({ Name: name, Pad: "a".repeat(bytes - empty.length) })
      );
    };

    const send = (body: string, zipped: boolean): Serve => {
      const payload = zipped ? gzipSync(body) : Buffer.from(body);
      return (res) => {
        res.setHeader("content-type", "application/json");
        if (zipped) res.setHeader("content-encoding", "gzip");
        res.end(payload);
      };
    };

    const byGateway =
      (gateways: Record<Gateway, Serve>): Serve =>
      (res, gateway) =>
        gateways[gateway](res, gateway);

    const notFound: Serve = (res) => {
      res.statusCode = 404;
      res.end();
    };

    const nameAndSize = (db: Db, id = itemID) => {
      const { Name, Pad } = valuesOf(db, id);
      return { name: Name, padded: Boolean(Pad) };
    };

    for (const [encoding, zipped] of [
      ["plain", false],
      ["gzip", true],
    ] as const) {
      it(`loads a ${encoding} body of 4 MB`, async () => {
        const db = await indexItem(
          byGateway({
            first: send(bodyOf(4 * MB), zipped),
            backup: notFound,
          })
        );

        expect(nameAndSize(db)).to.deep.equal({ name: "X", padded: true });
      });

      it(`asks the next gateway after a ${encoding} body of 6 MB`, async () => {
        const db = await indexItem(
          byGateway({
            first: send(bodyOf(6 * MB, "Large"), zipped),
            backup: send(bodyOf(1_000, "Small"), false),
          })
        );

        expect(valuesOf(db).Name).to.equal("Small");
      });

      it(`stores the entry without file data when all ${encoding} bodies have 6 MB`, async () => {
        const db = await indexItem(send(bodyOf(6 * MB), zipped));

        expect(indexedItem(db, itemID)?.status).to.equal("Registered");
        expect(propsOf(db)).to.deep.equal([]);
      });
    }

    it("accepts or refuses a body by its size after decompression", async () => {
      const random = seededRandom(9);
      const accepted = [
        5 * MB,
        ...Array.from({ length: 5 }, () => random.integer(1_000, 5 * MB)),
      ];
      const refused = [
        5 * MIB + 1,
        ...Array.from({ length: 5 }, () =>
          random.integer(5 * MIB + 1, 8 * MB)
        ),
      ];

      for (const [sizes, fits] of [
        [accepted, true],
        [refused, false],
      ] as const) {
        for (const bytes of sizes) {
          for (const zipped of [false, true]) {
            chain.files["item.json"] = send(bodyOf(bytes), zipped);

            const { output } = await runEffect(fetchItemData, {
              ipfsHash: "item.json",
            });

            expect(
              output !== undefined,
              `${bytes} bytes, gzip ${zipped}`
            ).to.equal(fits);
          }
        }
      }
    });

    it("drops an item body that is still arriving after 15 seconds", async function () {
      this.timeout(90_000);
      restoreWaits();
      const [inTime, late, lateEverywhere] = ["ab", "cd", "ef"].map(
        (byte) => "0x" + byte.repeat(32)
      );
      const openSeconds: Record<string, number> = {};
      const trickle =
        (name: string, seconds: number): Serve =>
        async (res) => {
          const start = performance.now();
          res.on("close", () => {
            openSeconds[name] = (performance.now() - start) / 1_000;
          });
          res.setHeader("content-type", "application/json");
          for (let second = 0; second < seconds; second++) {
            if (res.destroyed) return;
            if (second >= 8) res.write(" ");
            await realWait(1_000);
          }
          res.end(JSON.stringify(itemFile({ Name: "Slow" })));
        };
      const backup = send(JSON.stringify(itemFile({ Name: "Backup" })), false);
      chain.files["in-time.json"] = byGateway({
        first: trickle("in time", 12),
        backup,
      });
      chain.files["late.json"] = byGateway({
        first: trickle("late", 25),
        backup,
      });
      const lateThenMissing = [trickle("late everywhere", 25)];
      chain.files["late-everywhere.json"] = byGateway({
        first: (res, gateway) =>
          (lateThenMissing.pop() ?? notFound)(res, gateway),
        backup: notFound,
      });

      const db = await indexItems({
        [inTime]: "in-time.json",
        [late]: "late.json",
        [lateEverywhere]: "late-everywhere.json",
      });

      expect(valuesOf(db, inTime)).to.deep.equal({ Name: "Slow" });
      expect(valuesOf(db, late)).to.deep.equal({ Name: "Backup" });
      expect(indexedItem(db, lateEverywhere)?.status).to.equal("Registered");
      expect(propsOf(db, lateEverywhere)).to.deep.equal([]);
      expect(openSeconds["late"]).to.be.at.most(18);
      expect(openSeconds["late everywhere"]).to.be.at.most(18);
    });
  });

  describe("A10: a failed download", () => {
    const failOnce = (body: unknown) => {
      const failed = new Set<Gateway>();
      return ((res, gateway) => {
        if (failed.has(gateway)) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body));
          return;
        }
        failed.add(gateway);
        res.statusCode = 504;
        res.end();
      }) satisfies Serve;
    };

    it("of an evidence or registry file is tried again, so a file that loads later is stored", async () => {
      chain.files["evidence.json"] = failOnce({ title: "X" });
      chain.files["registry.json"] = failOnce({ metadata: { tcrTitle: "X" } });

      const evidence = await runEffect(fetchEvidenceData, {
        ipfsHash: "evidence.json",
      });
      const registry = await runEffect(fetchRegistryMetadata, {
        ipfsHash: "registry.json",
      });

      expect(evidence.output?.title).to.equal("X");
      expect(registry.output?.metadata?.tcrTitle).to.equal("X");
    });

    it("of an item file is not tried again at once, so the item waits for a later fetch", async () => {
      const db = await indexItem(failOnce(itemFile({ Name: "X" })));

      expect(indexedItem(db, itemID)?.status).to.equal("Registered");
      expect(propsOf(db)).to.deep.equal([]);
    });

    const effects = {
      item: () => runEffect(fetchItemData, { ipfsHash: "file.json" }),
      evidence: () => runEffect(fetchEvidenceData, { ipfsHash: "file.json" }),
      registry: () =>
        runEffect(fetchRegistryMetadata, { ipfsHash: "file.json" }),
    };

    for (const [name, run] of Object.entries(effects)) {
      it(`is not cached for ${name} files, and a loaded file is`, async () => {
        expect(await run()).to.deep.equal({ output: undefined, cached: false });

        chain.files["file.json"] = {
          ...itemFile({ Name: "X" }),
          title: "X",
          metadata: { tcrTitle: "X" },
        };
        const loaded = await run();

        expect(loaded.output).to.not.equal(undefined);
        expect(loaded.cached).to.equal(true);
      });
    }
  });
});
