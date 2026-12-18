import { TestHelpers } from "generated";
import { chain, revertsWith } from "./chain";

const { MockDb, LightGTCRFactory, LightGeneralizedTCR, IArbitrator, Addresses } =
  TestHelpers;

export type Db = ReturnType<typeof MockDb.createMockDb>;
export type Events = Parameters<Db["processEvents"]>[0];

export const list = Addresses.mockAddresses[0];
export const registryID = list.toLowerCase();
export const arbitrator = Addresses.mockAddresses[2];
export const requester = Addresses.mockAddresses[3];
export const challenger = Addresses.mockAddresses[4];
const factory = Addresses.mockAddresses[1];

export const REFUSED = 0;
export const REQUESTER_WINS = 1;
export const CHALLENGER_WINS = 2;
export type Ruling = 0 | 1 | 2;

const STATUS = [
  "Absent",
  "Registered",
  "RegistrationRequested",
  "ClearingRequested",
] as const;
export type Status = (typeof STATUS)[number];
const OUTCOME = ["None", "Accept", "Reject"] as const;

type Round = { paidRequester: bigint; paidChallenger: bigint };
type Request = {
  adds: boolean;
  disputeID: bigint | undefined;
  ruling: Ruling;
  resolved: boolean;
  rounds: Round[];
};
type Item = { status: Status; requests: Request[] };
type State = { items: Record<string, Item>; disputes: Record<string, string> };

export const FIRST_BLOCK = 30_000_000;

export class LightList {
  private state: State = { items: {}, disputes: {} };
  private readonly history: { block: number; state: State }[] = [];
  private events: Events = [];
  private logIndex = 0;
  readonly blocks: Events[] = [];

  constructor(private block = FIRST_BLOCK) {
    chain.reads = {
      arbitrator: () => arbitrator,
      getItemInfo: ([id], block) => {
        const item = this.at(block).items[id as string];
        if (!item) return [0, 0n, 0n];
        return [
          STATUS.indexOf(item.status),
          BigInt(item.requests.length),
          0n,
        ];
      },
      getRequestInfo: ([id, index], block) => {
        const request =
          this.at(block).items[id as string]?.requests[Number(index)];
        if (!request) return revertsWith("0x");
        const disputed = request.disputeID !== undefined;
        return [
          disputed,
          request.disputeID ?? 0n,
          1n,
          request.resolved,
          [list, requester, disputed ? challenger : `0x${"0".repeat(40)}`],
          BigInt(request.rounds.length),
          request.ruling,
          arbitrator,
          "0x",
          0n,
        ];
      },
      getRoundInfo: ([id, request, round], block) => {
        const info =
          this.at(block).items[id as string]?.requests[Number(request)]
            ?.rounds[Number(round)];
        if (!info) return revertsWith("0x");
        const { paidRequester, paidChallenger } = info;
        return [
          false,
          [0n, paidRequester, paidChallenger],
          [false, paidRequester > 0n, paidChallenger > 0n],
          paidRequester + paidChallenger,
        ];
      },
      arbitratorDisputeIDToItemID: ([, disputeID], block) =>
        this.at(block).disputes[String(disputeID)] ?? `0x${"0".repeat(64)}`,
      submissionBaseDeposit: () => 5n,
      removalBaseDeposit: () => 7n,
      appealPeriod: () => [100n, 200n],
      currentRuling: () => 1n,
    };
  }

  private at(block: bigint): State {
    const past = this.history.filter((entry) => BigInt(entry.block) <= block);
    return past[past.length - 1]?.state ?? { items: {}, disputes: {} };
  }

  private item(id: string) {
    const item = this.state.items[id];
    if (!item) throw new Error(`The list has no entry ${id}`);
    return item;
  }

  private meta(srcAddress = list) {
    return {
      chainId: 100,
      srcAddress,
      logIndex: this.logIndex++,
      block: { number: this.block, timestamp: this.block },
    };
  }

  private expectStatus(id: string, status: Status) {
    const current = this.status(id);
    if (current !== status) {
      throw new Error(`Entry ${id} is ${current}, not ${status}`);
    }
  }

  private changed(id: string, status: Status, _updatedDirectly: boolean) {
    this.item(id).status = status;
    this.events.push(
      LightGeneralizedTCR.ItemStatusChange.createMockEvent({
        _itemID: id,
        _updatedDirectly,
        mockEventData: this.meta(),
      })
    );
  }

  private announce(id: string, file: string, _addedDirectly: boolean) {
    this.expectStatus(id, "Absent");
    this.state.items[id] ??= { status: "Absent", requests: [] };
    if (this.item(id).requests.length > 0) return;
    this.events.push(
      LightGeneralizedTCR.NewItem.createMockEvent({
        _itemID: id,
        _data: `/ipfs/${file}`,
        _addedDirectly,
        mockEventData: this.meta(),
      })
    );
  }

  private request(id: string, adds: boolean) {
    const item = this.item(id);
    item.status = adds ? "RegistrationRequested" : "ClearingRequested";
    item.requests.push({
      adds,
      disputeID: undefined,
      ruling: REFUSED,
      resolved: false,
      rounds: [{ paidRequester: 1n, paidChallenger: 0n }],
    });
    this.events.push(
      LightGeneralizedTCR.RequestSubmitted.createMockEvent({
        _itemID: id,
        _evidenceGroupID: BigInt(item.requests.length),
        mockEventData: this.meta(),
      })
    );
    this.contribute(id, 0, REQUESTER_WINS);
  }

  private contribute(id: string, round: number, side: Ruling) {
    this.events.push(
      LightGeneralizedTCR.Contribution.createMockEvent({
        _itemID: id,
        _requestID: BigInt(this.item(id).requests.length - 1),
        _roundID: BigInt(round),
        _contributor: side === REQUESTER_WINS ? requester : challenger,
        _contribution: 1n,
        _side: BigInt(side),
        mockEventData: this.meta(),
      })
    );
  }

  private open(id: string): Request {
    const { requests } = this.item(id);
    const request = requests[requests.length - 1];
    if (!request || request.resolved) {
      throw new Error(`Entry ${id} has no open request`);
    }
    return request;
  }

  private resolve(id: string, succeeds: boolean) {
    const request = this.open(id);
    request.resolved = true;
    this.changed(
      id,
      request.adds === succeeds ? "Registered" : "Absent",
      false
    );
  }

  status(id: string): Status {
    return this.state.items[id]?.status ?? "Absent";
  }

  isDisputed(id: string) {
    const requests = this.state.items[id]?.requests ?? [];
    const last = requests[requests.length - 1];
    return Boolean(last && !last.resolved && last.disputeID !== undefined);
  }

  ids() {
    return Object.keys(this.state.items);
  }

  addItem(id: string, file = "item.json") {
    this.announce(id, file, false);
    this.request(id, true);
    return this;
  }

  addItemDirectly(id: string, file = "item.json") {
    this.announce(id, file, true);
    this.changed(id, "Registered", true);
    return this;
  }

  removeItem(id: string) {
    this.expectStatus(id, "Registered");
    this.request(id, false);
    return this;
  }

  removeItemDirectly(id: string) {
    this.expectStatus(id, "Registered");
    this.changed(id, "Absent", true);
    return this;
  }

  executeRequest(id: string) {
    if (this.isDisputed(id)) throw new Error(`Entry ${id} is disputed`);
    this.resolve(id, true);
    return this;
  }

  challenge(id: string) {
    const request = this.open(id);
    const disputeID = BigInt(Object.keys(this.state.disputes).length + 1);
    request.disputeID = disputeID;
    request.rounds[0].paidChallenger = 1n;
    request.rounds.push({ paidRequester: 0n, paidChallenger: 0n });
    this.state.disputes[String(disputeID)] = id;
    this.events.push(
      LightGeneralizedTCR.Dispute.createMockEvent({
        _arbitrator: arbitrator,
        _disputeID: disputeID,
        mockEventData: this.meta(),
      })
    );
    this.contribute(id, 0, CHALLENGER_WINS);
    return this;
  }

  fundAppeal(id: string) {
    const { rounds, disputeID } = this.open(id);
    const round = rounds.length - 1;
    rounds[round] = { paidRequester: 1n, paidChallenger: 1n };
    this.contribute(id, round, REQUESTER_WINS);
    this.contribute(id, round, CHALLENGER_WINS);
    rounds.push({ paidRequester: 0n, paidChallenger: 0n });
    this.events.push(
      IArbitrator.AppealDecision.createMockEvent({
        _disputeID: disputeID,
        _arbitrable: list,
        mockEventData: this.meta(arbitrator),
      })
    );
    return this;
  }

  appealPossible(id: string) {
    this.events.push(
      IArbitrator.AppealPossible.createMockEvent({
        _disputeID: this.open(id).disputeID,
        _arbitrable: list,
        mockEventData: this.meta(arbitrator),
      })
    );
    return this;
  }

  rule(id: string, ruling: Ruling) {
    const request = this.open(id);
    request.ruling = ruling;
    this.events.push(
      LightGeneralizedTCR.Ruling.createMockEvent({
        _arbitrator: arbitrator,
        _disputeID: request.disputeID,
        _ruling: BigInt(ruling),
        mockEventData: this.meta(),
      })
    );
    this.resolve(id, ruling === REQUESTER_WINS);
    return this;
  }

  mine(): Events {
    const mined = this.events;
    this.history.push({
      block: this.block,
      state: structuredClone(this.state),
    });
    this.blocks.push(mined);
    this.events = [];
    this.block++;
    return mined;
  }

  counters() {
    const counters = {
      numberOfAbsent: 0n,
      numberOfRegistered: 0n,
      numberOfRegistrationRequested: 0n,
      numberOfClearingRequested: 0n,
      numberOfChallengedRegistrations: 0n,
      numberOfChallengedClearing: 0n,
    };
    for (const id of this.ids()) {
      const disputed = this.isDisputed(id);
      switch (this.status(id)) {
        case "Absent":
          counters.numberOfAbsent++;
          break;
        case "Registered":
          counters.numberOfRegistered++;
          break;
        case "RegistrationRequested":
          if (disputed) counters.numberOfChallengedRegistrations++;
          else counters.numberOfRegistrationRequested++;
          break;
        case "ClearingRequested":
          if (disputed) counters.numberOfChallengedClearing++;
          else counters.numberOfClearingRequested++;
      }
    }
    return counters;
  }

  requests(id: string) {
    return this.item(id).requests.map(({ resolved, ruling }, index) => ({
      id: `${id}@${registryID}-${index}`,
      resolved,
      disputeOutcome: OUTCOME[ruling],
    }));
  }
}

export const emptyList = () =>
  MockDb.createMockDb().processEvents([
    LightGTCRFactory.NewGTCR.createMockEvent({
      _address: list,
      mockEventData: {
        chainId: 100,
        srcAddress: factory,
        logIndex: 0,
        block: { number: 1, timestamp: 1 },
      },
    }),
  ]);

export const indexedCounters = (db: Db) => {
  const registry = db.entities.LRegistry.get(registryID);
  if (!registry) throw new Error("The list is not indexed");
  const {
    numberOfAbsent,
    numberOfRegistered,
    numberOfRegistrationRequested,
    numberOfClearingRequested,
    numberOfChallengedRegistrations,
    numberOfChallengedClearing,
  } = registry;
  return {
    numberOfAbsent,
    numberOfRegistered,
    numberOfRegistrationRequested,
    numberOfClearingRequested,
    numberOfChallengedRegistrations,
    numberOfChallengedClearing,
  };
};

export const indexedItem = (db: Db, id: string) =>
  db.entities.LItem.get(`${id}@${registryID}`);
