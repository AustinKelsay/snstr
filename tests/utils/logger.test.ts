import {
  Logger as CoreLogger,
  LogLevel as CoreLogLevel,
} from "../../src/utils/logger.js";
import {
  Logger as CompatibilityLogger,
  LogLevel as CompatibilityLogLevel,
} from "../../src/nip46/utils/logger.js";

describe("logger compatibility seam", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("keeps core and NIP-46 exports identical at runtime", () => {
    expect(CompatibilityLogger).toBe(CoreLogger);
    expect(CompatibilityLogLevel).toBe(CoreLogLevel);
  });

  test("preserves logger level filtering and message formatting", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    const logger = new CompatibilityLogger({
      level: CompatibilityLogLevel.INFO,
      prefix: "compat",
    });

    logger.info("ready", "argument");
    logger.debug("hidden");

    expect(log).toHaveBeenCalledWith("[compat] ready", "argument");
    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();

    logger.setLevel(CompatibilityLogLevel.WARN);
    logger.warn("visible");

    expect(warn).toHaveBeenCalledWith("[compat] visible");
  });
});
