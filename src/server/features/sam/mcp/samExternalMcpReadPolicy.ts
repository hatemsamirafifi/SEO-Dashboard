import {
  getWordPressSiteUrlFromEndpoint,
  isWordPressWriteEndpoint,
} from "@/shared/samWordPressEndpoint";
import {
  isWordPressMutatingAbility,
  isWordPressReadAbility,
  isWordPressWriteAbility,
  matchesWordPressReadAbility,
  OPENSEO_WP_WRITE_ABILITIES,
} from "../wordpress/samWordPressAbilities";
import type { ExternalMcpTool } from "./SamExternalMcpRepository";
import { compileAndValidateToolInput } from "./samExternalMcpSchemaValidator";

const wrapperName =
  /(?:^|[_.:/-])(?:execute|exec|invoke|dispatch|call|run|perform|proxy|batch|rpc|request|eval|query|sql)(?:$|[_.:/-])/i;
const mutationName =
  /(?:^|[_.:/-])(?:write|create|update|set|add|edit|save|delete|remove|publish|unpublish|schedule|enable|disable|activate|deactivate|install|uninstall|deploy|admin|destroy|restore|mutate|patch|import|sync|reset|purge|upsert|insert|send|submit|manage|grant|revoke|approve|cancel|execute|invoke|dispatch)(?:$|[_.:/-])/i;
const readName =
  /(?:^|[.:/])(?:(?:wordpress|wp|openseo)[_-])?(?:get|list|read|search|find|inspect|describe|lookup|count|fetch)(?:$|[_.:/-])/i;
const wordPressWrapper = /^(?:mcp-adapter-)?execute[-_]ability$/i;
const selectorKey =
  /^(?:ability|action|operation|command|method|executor|selector|tool)(?:id|slug|name|s)?$/i;
const forbiddenKey = /^(?:__proto__|prototype|constructor)$/i;

export type ExternalMcpNestedDispatchContract = {
  selectorKey: string;
  argumentsKey: string;
  allowlistedReadSelectors: ReadonlyMap<string, Record<string, unknown>>;
};

export function isExternalMcpDispatchWrapper(name: string): boolean {
  return wrapperName.test(name);
}

function isNamedRead(name: string): boolean {
  return (
    readName.test(name) &&
    !mutationName.test(name) &&
    !isExternalMcpDispatchWrapper(name)
  );
}

export function isExternalMcpReadTool(tool: ExternalMcpTool): boolean {
  return (
    tool.sideEffectHint !== "write" &&
    isNamedRead(tool.remoteName) &&
    (tool.identityDiscriminator === "mcp_tool"
      ? tool.abilitySlug === null
      : tool.identityDiscriminator === "wp_ability" &&
        tool.abilitySlug !== null &&
        isNamedRead(tool.abilitySlug))
  );
}

type ReadConnection = { kind: string; endpointUrl: string };

export function isOpenSeoWordPressConnection(
  connection: ReadConnection,
): boolean {
  return (
    connection.kind === "wordpress" &&
    getWordPressSiteUrlFromEndpoint(connection.endpointUrl) !== null
  );
}

export function isOpenSeoWordPressWriteServerReadHelper(
  tool: ExternalMcpTool,
  connection: ReadConnection,
): boolean {
  if (!isOpenSeoWordPressWriteServerConnection(connection)) return false;
  return (
    tool.sideEffectHint !== "write" &&
    [
      OPENSEO_WP_WRITE_ABILITIES.getDraftState,
      OPENSEO_WP_WRITE_ABILITIES.getMutationReceipt,
      OPENSEO_WP_WRITE_ABILITIES.listMutationReceipts,
    ].some((ability) => matchesWordPressReadAbility(tool, ability))
  );
}

export function isExternalMcpConnectionReadTool(
  tool: ExternalMcpTool,
  connection: ReadConnection,
): boolean {
  if (isOpenSeoWordPressWriteServerReadHelper(tool, connection)) return true;
  return (
    isExternalMcpReadTool(tool) &&
    (!isOpenSeoWordPressConnection(connection) || isWordPressReadAbility(tool))
  );
}

export function isOpenSeoWordPressWriteServerConnection(
  connection: ReadConnection,
): boolean {
  return (
    isOpenSeoWordPressConnection(connection) &&
    isWordPressWriteEndpoint(connection.endpointUrl)
  );
}

export function isOpenSeoWordPressWriteEligibleTool(
  tool: ExternalMcpTool,
  connection: ReadConnection,
): boolean {
  return (
    isOpenSeoWordPressWriteServerConnection(connection) &&
    !isExternalMcpDispatchWrapper(tool.remoteName) &&
    isWordPressWriteAbility(tool)
  );
}

export function isOpenSeoWordPressMutatingTool(
  tool: ExternalMcpTool,
  connection: ReadConnection,
): boolean {
  return (
    isOpenSeoWordPressWriteEligibleTool(tool, connection) &&
    isWordPressMutatingAbility(tool)
  );
}

export function getReviewedWordPressDispatchContract(
  tool: ExternalMcpTool,
  inputSchema: unknown,
): ExternalMcpNestedDispatchContract | undefined {
  if (
    tool.sideEffectHint === "write" ||
    tool.identityDiscriminator !== "wp_ability" ||
    !tool.abilitySlug ||
    !isNamedRead(tool.abilitySlug) ||
    !wordPressWrapper.test(tool.remoteName) ||
    !inputSchema ||
    typeof inputSchema !== "object" ||
    !("properties" in inputSchema)
  )
    return;
  const { properties } = inputSchema;
  if (
    !properties ||
    typeof properties !== "object" ||
    !("ability" in properties) ||
    !("parameters" in properties)
  )
    return;
  const { ability, parameters } = properties;
  if (
    !ability ||
    typeof ability !== "object" ||
    !("const" in ability) ||
    ability.const !== tool.abilitySlug ||
    !parameters ||
    typeof parameters !== "object" ||
    !("type" in parameters) ||
    parameters.type !== "object" ||
    !("additionalProperties" in parameters) ||
    parameters.additionalProperties !== false
  )
    return;
  return createWordPressAbilityPolicy(
    new Map([[tool.abilitySlug, parameters]]),
  );
}

function isSafeDispatchData(value: unknown): boolean {
  const stack = [{ value, depth: 0 }];
  let count = 0;
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || ++count > 10_000 || node.depth > 20) return false;
    if (node.value === null || typeof node.value !== "object") continue;
    const prototype: unknown = Object.getPrototypeOf(node.value);
    const array = Array.isArray(node.value);
    if (
      prototype !== (array ? Array.prototype : Object.prototype) &&
      prototype !== null
    ) {
      return false;
    }
    for (const key of Reflect.ownKeys(node.value)) {
      if (
        typeof key !== "string" ||
        forbiddenKey.test(key) ||
        selectorKey.test(key.replaceAll(/[^a-z\d]/gi, ""))
      )
        return false;
      const field = Object.getOwnPropertyDescriptor(node.value, key);
      if (!field || !("value" in field)) return false;
      stack.push({ value: field.value, depth: node.depth + 1 });
    }
  }
  return true;
}

export function evaluateNestedDispatchPolicy(
  toolName: string,
  args: unknown,
  contract?: ExternalMcpNestedDispatchContract,
): boolean {
  if (!isExternalMcpDispatchWrapper(toolName)) return isSafeDispatchData(args);
  if (
    !contract ||
    !args ||
    typeof args !== "object" ||
    Object.getPrototypeOf(args) !== Object.prototype ||
    Reflect.ownKeys(args).length !== 2
  )
    return false;

  const selector = Object.getOwnPropertyDescriptor(args, contract.selectorKey);
  const payload = Object.getOwnPropertyDescriptor(args, contract.argumentsKey);
  if (
    !selector ||
    !("value" in selector) ||
    typeof selector.value !== "string" ||
    !isNamedRead(selector.value) ||
    !payload ||
    !("value" in payload) ||
    !isSafeDispatchData(payload.value)
  )
    return false;

  const schema = contract.allowlistedReadSelectors.get(selector.value);
  return (
    schema !== undefined &&
    compileAndValidateToolInput(schema, payload.value).valid
  );
}

export function createWordPressAbilityPolicy(
  allowlistedReadSelectors: ExternalMcpNestedDispatchContract["allowlistedReadSelectors"],
): ExternalMcpNestedDispatchContract {
  return {
    selectorKey: "ability",
    argumentsKey: "parameters",
    allowlistedReadSelectors,
  };
}
