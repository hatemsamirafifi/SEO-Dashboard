import {
  externalMcpAuthTypeSchema,
  externalMcpCostClassSchema,
  externalMcpTransportSchema,
} from "../shared/samExternalMcp";

function columnEnum<Value extends string>([first, ...rest]: readonly Value[]): [
  Value,
  ...Value[],
] {
  if (first === undefined)
    throw new Error("Expected a non-empty MCP column enum.");
  return [first, ...rest];
}

export const samMcpColumnEnums = {
  authKind: columnEnum(externalMcpAuthTypeSchema.options),
  costClass: columnEnum(externalMcpCostClassSchema.options),
  transport: columnEnum(externalMcpTransportSchema.options),
};
