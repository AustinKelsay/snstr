import { RelayEvent } from "../../src/index.js";
import type { RelayInterface } from "../../src/index.js";
import type { RelayTestContext, RelayTestMock } from "../../src/testing/index.js";
// @ts-expect-error Relay test helpers are available only from the testing entrypoint.
import type { RelayTestContext as RootRelayTestContext } from "../../src/index.js";

void (undefined as unknown as RootRelayTestContext);

describe("testing entrypoint relay context types", () => {
  test("accepts framework-neutral and Jest mock callables", () => {
    const plainMock: RelayTestMock = (...args: unknown[]) => args.length;
    const jestMock = vi.fn();
    const typedMock = (id: string, accepted: boolean): string =>
      `${id}:${accepted}`;
    const context: RelayTestContext = {
      relay: {} as RelayInterface,
      originals: {},
      mocks: {
        send: plainMock,
        connect: typedMock,
        handlers: {
          [RelayEvent.OK]: jestMock,
        },
      },
      capturedCallbacks: {},
    };

    expect(context.mocks.send?.("request")).toBe(1);
    expect(context.mocks.connect).toBe(typedMock);
    expect(context.mocks.handlers?.[RelayEvent.OK]).toBe(jestMock);
  });

  test("preserves event-specific captured callback types", () => {
    const context: RelayTestContext = {
      relay: {} as RelayInterface,
      originals: {},
      mocks: {},
      capturedCallbacks: {
        [RelayEvent.OK]: [(_id, accepted) => void accepted],
        [RelayEvent.Error]: [(_relay, error) => void error],
        // @ts-expect-error Callback capture keys must be actual RelayEvent values.
        message: [],
      },
    };

    expect(context.capturedCallbacks[RelayEvent.OK]).toHaveLength(1);
  });
});
