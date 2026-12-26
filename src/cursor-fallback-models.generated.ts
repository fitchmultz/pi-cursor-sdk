import type { ModelListItem } from "@cursor/sdk";

// Generated with @cursor/sdk@1.5.6 from 62 Cursor models.
// Refresh with: npm run refresh:cursor-snapshots -- --write
// Do not add secrets; this file stores public model metadata only.
export const FALLBACK_MODEL_ITEMS = [
	{
		id: "auto-smart",
		displayName: "Auto",
		parameters: [
			{
				id: "optimize_for",
				displayName: "Optimize For",
				values: [
					{
						value: "intelligence",
						displayName: "Intelligence"
					},
					{
						value: "balanced",
						displayName: "Balance"
					},
					{
						value: "cost",
						displayName: "Cost"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "optimize_for",
						value: "intelligence"
					}
				],
				displayName: "Auto Intelligence"
			},
			{
				params: [
					{
						id: "optimize_for",
						value: "balanced"
					}
				],
				displayName: "Auto Balance",
				isDefault: true
			},
			{
				params: [
					{
						id: "optimize_for",
						value: "cost"
					}
				],
				displayName: "Auto Cost"
			}
		]
	},
	{
		id: "aws-bedrock-ergo-1-0",
		displayName: "Amazon Ergo",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					}
				],
				displayName: "Amazon Ergo 300K Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					}
				],
				displayName: "Amazon Ergo 1M Medium",
				isDefault: true
			}
		]
	},
	{
		id: "claude-fable-5",
		displayName: "Claude Fable 5",
		aliases: [
			"fable",
			"fable-5",
			"fable-5"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5"
			}
		]
	},
	{
		id: "claude-fable-5-1",
		displayName: "Claude Fable 5.1",
		aliases: [
			"fable-5-1"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Fable 5.1",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Fable 5.1"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Fable 5.1"
			}
		]
	},
	{
		id: "claude-fable-5-2",
		displayName: "Claude Fable 5.2",
		aliases: [
			"fable-5-2",
			"fable-5.2"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Fable 5.2"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Fable 5.2"
			}
		]
	},
	{
		id: "claude-haiku-4-5",
		displayName: "Claude Haiku 4.5",
		aliases: [
			"haiku-latest",
			"haiku",
			"haiku-4.5",
			"haiku-4-5"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					}
				],
				displayName: "Claude Haiku 4.5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					}
				],
				displayName: "Claude Haiku 4.5",
				isDefault: true
			}
		]
	},
	{
		id: "claude-haiku-5-5",
		displayName: "Claude Haiku 5.5",
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Haiku 5.5 Low No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Haiku 5.5 Medium No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Haiku 5.5 High No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Haiku 5.5 Extra High No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Haiku 5.5 Max No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Haiku 5.5 1M Low No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Haiku 5.5 1M Medium No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Haiku 5.5 1M High No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Haiku 5.5 1M Extra High No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Haiku 5.5 1M Max No Thinking"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Haiku 5.5 Low"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Haiku 5.5 Medium"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Haiku 5.5 High"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Haiku 5.5 Extra High"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Haiku 5.5 Max"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Haiku 5.5 1M Low"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Haiku 5.5 1M Medium"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Haiku 5.5 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Haiku 5.5 1M Extra High"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Haiku 5.5 1M Max"
			}
		]
	},
	{
		id: "claude-opus-4-5",
		displayName: "Claude Opus 4.5",
		aliases: [
			"opus",
			"opus-4.5",
			"opus-4-5"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.5",
				isDefault: true
			}
		]
	},
	{
		id: "claude-opus-4-6",
		displayName: "Claude Opus 4.6",
		aliases: [
			"opus",
			"opus-4.6",
			"opus-4-6"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "200k",
						displayName: "200K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.6",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.6"
			}
		]
	},
	{
		id: "claude-opus-4-7",
		displayName: "Claude Opus 4.7",
		aliases: [
			"opus-4.7",
			"opus-4-7"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 4.7"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 4.7"
			}
		]
	},
	{
		id: "claude-opus-4-8",
		displayName: "Claude Opus 4.8",
		aliases: [
			"opus-latest",
			"opus",
			"opus-4.8",
			"opus-4-8"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 4.8",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Opus 4.8"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 4.8"
			}
		]
	},
	{
		id: "claude-opus-5",
		displayName: "Claude Opus 5",
		aliases: [
			"opus-latest",
			"opus",
			"opus-5"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5"
			}
		]
	},
	{
		id: "claude-opus-5-5",
		displayName: "Claude Opus 5.5",
		aliases: [
			"opus-latest",
			"opus",
			"opus-5.5",
			"opus-5-5"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Claude Opus 5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Claude Opus 5.5"
			}
		]
	},
	{
		id: "claude-opus-5-6",
		displayName: "Claude Opus 5.6",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 5.6 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 5.6 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 5.6 High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Opus 5.6 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 5.6 Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Opus 5.6 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Opus 5.6 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Opus 5.6 High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Opus 5.6 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Opus 5.6 Max"
			}
		]
	},
	{
		id: "claude-sonnet-4",
		displayName: "Claude Sonnet 4",
		aliases: [
			"sonnet",
			"sonnet-4"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "200k",
						displayName: "200K"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					}
				],
				displayName: "Claude Sonnet 4",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					}
				],
				displayName: "Claude Sonnet 4"
			}
		]
	},
	{
		id: "claude-sonnet-4-6",
		displayName: "Claude Sonnet 4.6",
		aliases: [
			"sonnet-latest",
			"sonnet",
			"sonnet-4.6",
			"sonnet-4-6"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "200k",
						displayName: "200K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "200k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 4.6",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 4.6"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 4.6"
			}
		]
	},
	{
		id: "claude-sonnet-5",
		displayName: "Claude Sonnet 5",
		aliases: [
			"sonnet-latest",
			"sonnet-5"
		],
		parameters: [
			{
				id: "thinking",
				displayName: "Thinking",
				values: [
					{
						value: "false"
					},
					{
						value: "true"
					}
				]
			},
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "false"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5",
				isDefault: true
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5"
			},
			{
				params: [
					{
						id: "thinking",
						value: "true"
					},
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5"
			}
		]
	},
	{
		id: "claude-sonnet-5-5",
		displayName: "Claude Sonnet 5.5",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5.5 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5.5 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5.5 High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5.5 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5.5 Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5.5 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5.5 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5.5 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5.5 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5.5 1M Max"
			}
		]
	},
	{
		id: "claude-sonnet-5-6",
		displayName: "Claude Sonnet 5.6",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5.6 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5.6 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5.6 High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5.6 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5.6 Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Claude Sonnet 5.6 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Claude Sonnet 5.6 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Claude Sonnet 5.6 High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Claude Sonnet 5.6 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Claude Sonnet 5.6 Max"
			}
		]
	},
	{
		id: "composer-2",
		displayName: "Composer 2",
		parameters: [
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Composer 2",
				isDefault: true
			},
			{
				params: [
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Composer 2"
			}
		]
	},
	{
		id: "composer-2.5",
		displayName: "Composer 2.5",
		aliases: [
			"composer-latest",
			"composer",
			"composer-2-5"
		],
		parameters: [
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Composer 2.5",
				isDefault: true
			},
			{
				params: [
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Composer 2.5"
			}
		]
	},
	{
		id: "deepseek-v41-flash-1017",
		displayName: "DeepSeek V4.1 Flash 1017",
		parameters: [
			{
				id: "reasoning_effort",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning_effort",
						value: "none"
					}
				],
				displayName: "DeepSeek V4.1 Flash 1017 None"
			},
			{
				params: [
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "DeepSeek V4.1 Flash 1017 Low"
			},
			{
				params: [
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "DeepSeek V4.1 Flash 1017 Medium"
			},
			{
				params: [
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "DeepSeek V4.1 Flash 1017 High"
			},
			{
				params: [
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "DeepSeek V4.1 Flash 1017 Max",
				isDefault: true
			}
		]
	},
	{
		id: "default",
		displayName: "Auto",
		aliases: [
			"auto"
		],
		variants: [
			{
				params: [],
				displayName: "Auto",
				isDefault: true
			}
		]
	},
	{
		id: "gemini-2.5-flash",
		displayName: "Gemini 2.5 Flash",
		aliases: [
			"gemini-flash"
		],
		variants: [
			{
				params: [],
				displayName: "Gemini 2.5 Flash",
				isDefault: true
			}
		]
	},
	{
		id: "gemini-3-flash",
		displayName: "Gemini 3 Flash",
		variants: [
			{
				params: [],
				displayName: "Gemini 3 Flash",
				isDefault: true
			}
		]
	},
	{
		id: "gemini-3.1-pro",
		displayName: "Gemini 3.1 Pro",
		aliases: [
			"gemini-latest",
			"gemini-pro-latest",
			"gemini",
			"gemini-pro"
		],
		variants: [
			{
				params: [],
				displayName: "Gemini 3.1 Pro",
				isDefault: true
			}
		]
	},
	{
		id: "gemini-3.5-flash",
		displayName: "Gemini 3.5 Flash",
		aliases: [
			"gemini-flash-latest",
			"gemini-flash"
		],
		variants: [
			{
				params: [],
				displayName: "Gemini 3.5 Flash",
				isDefault: true
			}
		]
	},
	{
		id: "gemini-3.8-flash",
		displayName: "Gemini 3.8 Flash",
		parameters: [
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini 3.8 Flash Low"
			},
			{
				params: [
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini 3.8 Flash Medium"
			},
			{
				params: [
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini 3.8 Flash High",
				isDefault: true
			}
		]
	},
	{
		id: "gemini-4-argon",
		displayName: "Gemini Argon",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Argon Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Argon Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Argon High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Argon 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Argon 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Argon 1M High"
			}
		]
	},
	{
		id: "gemini-4-carbon",
		displayName: "Gemini Carbon",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Carbon Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Carbon Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Carbon High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Carbon 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Carbon 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Carbon 1M High"
			}
		]
	},
	{
		id: "gemini-4-hydrogen",
		displayName: "Gemini Hydrogen",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Hydrogen Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Hydrogen Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Hydrogen High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Gemini Hydrogen Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Hydrogen 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Hydrogen 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Hydrogen 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Gemini Hydrogen 1M Extra High"
			}
		]
	},
	{
		id: "gemini-4-neon",
		displayName: "Gemini Neon",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Neon Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Neon Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Neon High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Gemini Neon Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Neon 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Neon 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Neon 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Gemini Neon 1M Extra High"
			}
		]
	},
	{
		id: "gemini-helium",
		displayName: "Gemini Helium",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "minimal",
						displayName: "Minimal"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "minimal"
					}
				],
				displayName: "Gemini Helium Minimal"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Helium Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Helium Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Helium High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Gemini Helium Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "minimal"
					}
				],
				displayName: "Gemini Helium 1M Minimal"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Gemini Helium 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Gemini Helium 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Gemini Helium 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Gemini Helium 1M Extra High"
			}
		]
	},
	{
		id: "glm-5.2",
		displayName: "GLM 5.2",
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "GLM 5.2 High",
				isDefault: true
			},
			{
				params: [
					{
						id: "reasoning",
						value: "max"
					}
				],
				displayName: "GLM 5.2 Max"
			}
		]
	},
	{
		id: "glm-5p3",
		displayName: "GLM 5.3",
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					}
				],
				displayName: "GLM 5.3 Low"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "GLM 5.3 High"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "max"
					}
				],
				displayName: "GLM 5.3 Max",
				isDefault: true
			}
		]
	},
	{
		id: "glm-5p3-flash",
		displayName: "GLM 5.3 Flash",
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					}
				],
				displayName: "GLM 5.3 Flash Low"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "GLM 5.3 Flash High"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "max"
					}
				],
				displayName: "GLM 5.3 Flash Max",
				isDefault: true
			}
		]
	},
	{
		id: "gpt-5.1",
		displayName: "GPT-5.1",
		aliases: [
			"gpt"
		],
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					}
				],
				displayName: "GPT-5.1"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					}
				],
				displayName: "GPT-5.1",
				isDefault: true
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "GPT-5.1"
			}
		]
	},
	{
		id: "gpt-5.2",
		displayName: "GPT-5.2",
		aliases: [
			"gpt"
		],
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "extra-high",
						displayName: "Extra High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.2"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.2"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.2"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.2"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.2"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.2",
				isDefault: true
			},
			{
				params: [
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.2"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.2"
			}
		]
	},
	{
		id: "gpt-5.3-codex",
		displayName: "Codex 5.3",
		aliases: [
			"codex-latest",
			"codex",
			"codex-5.3"
		],
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "extra-high",
						displayName: "Extra High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Codex 5.3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Codex 5.3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Codex 5.3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Codex 5.3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Codex 5.3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Codex 5.3",
				isDefault: true
			},
			{
				params: [
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Codex 5.3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Codex 5.3"
			}
		]
	},
	{
		id: "gpt-5.4",
		displayName: "GPT-5.4",
		aliases: [
			"gpt"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "extra-high",
						displayName: "Extra High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.4"
			}
		]
	},
	{
		id: "gpt-5.4-mini",
		displayName: "GPT-5.4 Mini",
		aliases: [
			"gpt-mini-latest",
			"gpt-mini"
		],
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "none"
					}
				],
				displayName: "GPT-5.4 Mini"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					}
				],
				displayName: "GPT-5.4 Mini"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					}
				],
				displayName: "GPT-5.4 Mini",
				isDefault: true
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "GPT-5.4 Mini"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "xhigh"
					}
				],
				displayName: "GPT-5.4 Mini"
			}
		]
	},
	{
		id: "gpt-5.4-nano",
		displayName: "GPT-5.4 Nano",
		aliases: [
			"gpt-nano-latest",
			"gpt-nano"
		],
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "none"
					}
				],
				displayName: "GPT-5.4 Nano"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					}
				],
				displayName: "GPT-5.4 Nano"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "medium"
					}
				],
				displayName: "GPT-5.4 Nano",
				isDefault: true
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "GPT-5.4 Nano"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "xhigh"
					}
				],
				displayName: "GPT-5.4 Nano"
			}
		]
	},
	{
		id: "gpt-5.5",
		displayName: "GPT-5.5",
		aliases: [
			"gpt-5-5"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "extra-high",
						displayName: "Extra High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "extra-high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.5"
			}
		]
	},
	{
		id: "gpt-5.6-luna",
		displayName: "GPT-5.6 Luna",
		aliases: [
			"gpt-5-6-luna"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Luna"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Luna"
			}
		]
	},
	{
		id: "gpt-5.6-sol",
		displayName: "GPT-5.6 Sol",
		aliases: [
			"gpt-latest",
			"gpt",
			"gpt-5-6-sol",
			"gpt-5.6"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Sol"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Sol"
			}
		]
	},
	{
		id: "gpt-5.6-terra",
		displayName: "GPT-5.6 Terra",
		aliases: [
			"gpt-5-6-terra"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-5.6 Terra"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-5.6 Terra"
			}
		]
	},
	{
		id: "gpt-6-astra",
		displayName: "GPT-6 Astra",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Astra 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Astra 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6-luna",
		displayName: "GPT-6 Luna",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna None"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna None Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna 1M None"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna 1M None Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Luna 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Luna 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6-sol",
		displayName: "GPT-6 Sol",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol None"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol None Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol 1M None"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol 1M None Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6 Sol 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6 Sol 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6.1-sol",
		displayName: "GPT-6.1 Sol",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Sol 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Sol 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6.1-terra",
		displayName: "GPT-6.1 Terra",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "none",
						displayName: "None"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra None"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra None Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra 1M None"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "none"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra 1M None Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra 1M Medium",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.1 Terra 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.1 Terra 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6.2-astra",
		displayName: "GPT-6.2 Astra",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Astra 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Astra 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6.2-sol",
		displayName: "GPT-6.2 Sol",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.2 Sol 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.2 Sol 1M Max Fast"
			}
		]
	},
	{
		id: "gpt-6.3-astra",
		displayName: "GPT-6.3 Astra",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "272k",
						displayName: "272K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra Low"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra Max"
			},
			{
				params: [
					{
						id: "context",
						value: "272k"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra Max Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra 1M Low Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra 1M Medium Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra 1M High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra 1M High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra 1M Extra High Fast"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "GPT-6.3 Astra 1M Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning",
						value: "max"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "GPT-6.3 Astra 1M Max Fast"
			}
		]
	},
	{
		id: "grok-4.5",
		displayName: "Grok 4.5",
		parameters: [
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast​"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.5"
			},
			{
				params: [
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.5"
			},
			{
				params: [
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.5"
			},
			{
				params: [
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.5"
			},
			{
				params: [
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.5"
			},
			{
				params: [
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.5",
				isDefault: true
			}
		]
	},
	{
		id: "grok-4.6",
		displayName: "Grok 4.6",
		parameters: [
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast​​"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.6"
			},
			{
				params: [
					{
						id: "effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.6"
			},
			{
				params: [
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.6"
			},
			{
				params: [
					{
						id: "effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.6"
			},
			{
				params: [
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.6"
			},
			{
				params: [
					{
						id: "effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.6",
				isDefault: true
			},
			{
				params: [
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.6"
			},
			{
				params: [
					{
						id: "effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.6"
			}
		]
	},
	{
		id: "grok-4.7",
		displayName: "Grok 4.7",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "256k",
						displayName: "256K"
					},
					{
						value: "500k",
						displayName: "500K"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Effort",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					}
				]
			},
			{
				id: "fast",
				displayName: "Fast",
				values: [
					{
						value: "false"
					},
					{
						value: "true",
						displayName: "Fast​​"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 Low Fast​​"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 Medium Fast​​"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 High"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 High Fast​​"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "256k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 Extra High Fast​​"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 Low Fast​​"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 Medium Fast​​"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 High"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 High Fast​​",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "false"
					}
				],
				displayName: "Grok 4.7 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "500k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					},
					{
						id: "fast",
						value: "true"
					}
				],
				displayName: "Grok 4.7 Extra High Fast​​"
			}
		]
	},
	{
		id: "kimi-k2.7-code",
		displayName: "Kimi K2.7 Code",
		aliases: [
			"kimi",
			"kimi-latest"
		],
		variants: [
			{
				params: [],
				displayName: "Kimi K2.7 Code",
				isDefault: true
			}
		]
	},
	{
		id: "kimi-k3",
		displayName: "Kimi K3",
		parameters: [
			{
				id: "reasoning",
				displayName: "Reasoning",
				values: [
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "reasoning",
						value: "low"
					}
				],
				displayName: "Kimi K3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "high"
					}
				],
				displayName: "Kimi K3"
			},
			{
				params: [
					{
						id: "reasoning",
						value: "max"
					}
				],
				displayName: "Kimi K3",
				isDefault: true
			}
		]
	},
	{
		id: "muse-ember-1.1",
		displayName: "Muse Ember 1.1",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Reasoning",
				values: [
					{
						value: "minimal",
						displayName: "Minimal"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "minimal"
					}
				],
				displayName: "Muse Ember 1.1 Minimal"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Muse Ember 1.1 Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Muse Ember 1.1 Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Muse Ember 1.1 High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Muse Ember 1.1 Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Muse Ember 1.1 Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "minimal"
					}
				],
				displayName: "Muse Ember 1.1 1M Minimal"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Muse Ember 1.1 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Muse Ember 1.1 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Muse Ember 1.1 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Muse Ember 1.1 1M Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Muse Ember 1.1 1M Max",
				isDefault: true
			}
		]
	},
	{
		id: "muse-spark-1.3",
		displayName: "Muse Spark 1.3",
		aliases: [
			"muse-spark",
			"muse"
		],
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "effort",
				displayName: "Effort",
				values: [
					{
						value: "minimal",
						displayName: "Minimal"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "minimal"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "minimal"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "low"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "medium"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "high"
					}
				],
				displayName: "Muse Spark 1.3",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "xhigh"
					}
				],
				displayName: "Muse Spark 1.3"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "effort",
						value: "max"
					}
				],
				displayName: "Muse Spark 1.3"
			}
		]
	},
	{
		id: "muse-wonder-1.0",
		displayName: "Muse Wonder",
		parameters: [
			{
				id: "context",
				displayName: "Context",
				values: [
					{
						value: "300k",
						displayName: "300K"
					},
					{
						value: "1m",
						displayName: "1M"
					}
				]
			},
			{
				id: "reasoning_effort",
				displayName: "Reasoning",
				values: [
					{
						value: "minimal",
						displayName: "Minimal"
					},
					{
						value: "low",
						displayName: "Low"
					},
					{
						value: "medium",
						displayName: "Medium"
					},
					{
						value: "high",
						displayName: "High"
					},
					{
						value: "xhigh",
						displayName: "Extra High"
					},
					{
						value: "max",
						displayName: "Max"
					}
				]
			}
		],
		variants: [
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "minimal"
					}
				],
				displayName: "Muse Wonder Minimal"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Muse Wonder Low"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Muse Wonder Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Muse Wonder High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Muse Wonder Extra High"
			},
			{
				params: [
					{
						id: "context",
						value: "300k"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Muse Wonder Max"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "minimal"
					}
				],
				displayName: "Muse Wonder 1M Minimal"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "low"
					}
				],
				displayName: "Muse Wonder 1M Low"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "medium"
					}
				],
				displayName: "Muse Wonder 1M Medium"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "high"
					}
				],
				displayName: "Muse Wonder 1M High"
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "xhigh"
					}
				],
				displayName: "Muse Wonder 1M Extra High",
				isDefault: true
			},
			{
				params: [
					{
						id: "context",
						value: "1m"
					},
					{
						id: "reasoning_effort",
						value: "max"
					}
				],
				displayName: "Muse Wonder 1M Max"
			}
		]
	}
] satisfies ModelListItem[];
