import {
  Logger as CoreLogger,
  LogLevel as CoreLogLevel,
} from "../../src/utils/logger.js";
import {
  Logger as Nip46Logger,
  LogLevel as Nip46LogLevel,
} from "../../src/nip46/index.js";

describe("logger exports", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("keeps core and NIP-46 exports identical at runtime", () => {
    expect(Nip46Logger).toBe(CoreLogger);
    expect(Nip46LogLevel).toBe(CoreLogLevel);
  });

  test("preserves logger level filtering and message formatting", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    const logger = new Nip46Logger({
      level: Nip46LogLevel.INFO,
      prefix: "compat",
    });

    logger.info("ready", "argument");
    logger.debug("hidden");

    expect(log).toHaveBeenCalledWith("[compat] ready", "argument");
    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();

    logger.setLevel(Nip46LogLevel.WARN);
    logger.warn("visible");

    expect(warn).toHaveBeenCalledWith("[compat] visible");
  });
});
