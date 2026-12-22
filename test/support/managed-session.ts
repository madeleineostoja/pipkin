import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { createFauxCore, InMemoryCredentialStore } from "@earendil-works/pi-ai";

const MANAGED_TEST_PROVIDER = "managed-completion-test";
const MANAGED_TEST_MODEL = "managed-completion-model";
export const MANAGED_TEST_CWD = "/managed-completion-workspace";

type FauxResponse = Parameters<
  ReturnType<typeof createFauxCore>["setResponses"]
>[0];
type CreateSessionOptions = NonNullable<
  Parameters<typeof createAgentSession>[0]
>;

export async function createManagedSessionHarness(
  responses: FauxResponse,
  harnessOptions: {
    extensionFactories?: ConstructorParameters<
      typeof DefaultResourceLoader
    >[0]["extensionFactories"];
  } = {},
) {
  const faux = createFauxCore({
    provider: MANAGED_TEST_PROVIDER,
    api: "openai-completions",
    models: [{ id: MANAGED_TEST_MODEL }],
  });
  const fauxModel = faux.getModel(MANAGED_TEST_MODEL);
  if (!fauxModel) {
    throw new Error("Missing faux test model.");
  }
  faux.setResponses(responses);
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
  });
  modelRuntime.registerProvider(MANAGED_TEST_PROVIDER, {
    api: fauxModel.api,
    baseUrl: fauxModel.baseUrl,
    apiKey: "test-key",
    streamSimple: faux.streamSimple,
    models: [
      {
        id: fauxModel.id,
        name: fauxModel.name,
        api: fauxModel.api,
        baseUrl: fauxModel.baseUrl,
        reasoning: fauxModel.reasoning,
        input: fauxModel.input,
        cost: fauxModel.cost,
        contextWindow: fauxModel.contextWindow,
        maxTokens: fauxModel.maxTokens,
      },
    ],
  });
  await modelRuntime.setRuntimeApiKey(MANAGED_TEST_PROVIDER, "test-key");
  const model = modelRuntime.getModel(
    MANAGED_TEST_PROVIDER,
    MANAGED_TEST_MODEL,
  );
  if (!model) {
    throw new Error("Test model registration failed.");
  }
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const createSession = async (options: CreateSessionOptions = {}) => {
    const cwd = options.cwd ?? MANAGED_TEST_CWD;
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      settingsManager,
      extensionFactories: harnessOptions.extensionFactories,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await resourceLoader.reload();
    const created = await createAgentSession({
      ...options,
      cwd,
      model,
      modelRuntime,
      settingsManager,
      resourceLoader,
      sessionManager: options.sessionManager ?? SessionManager.inMemory(cwd),
      noTools: "builtin",
    });
    return { session: created.session };
  };
  return { createSession, faux, model, modelRuntime };
}

export async function useLocalFixtureExecution(session: AgentSession) {
  // Evidence tests must also run inside hosts that cannot launch Seatbelt.
  // Change only this fixture session; kernel policy is not under test here.
  if (process.platform !== "darwin") {
    return;
  }
  const runner = session.extensionRunner;
  await runner
    .getCommand("sandbox")!
    .handler("off", runner.createCommandContext());
}
