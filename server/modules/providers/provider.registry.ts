import { ClaudeProvider } from '@/modules/providers/list/claude/claude.provider.js';
import { AcpProvider } from '@/modules/providers/list/acp/acp.provider.js';
import { CodexProvider } from '@/modules/providers/list/codex/codex.provider.js';
import { CursorProvider } from '@/modules/providers/list/cursor/cursor.provider.js';
import { OpenCodeProvider } from '@/modules/providers/list/opencode/opencode.provider.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

// Runtimes and notifications can import the registry before every provider
// module has finished evaluating. Construct the same singleton providers on
// first use, once the import graph is ready, rather than during module load.
let providers: Record<LLMProvider, IProvider> | undefined;
function getProviders(): Record<LLMProvider, IProvider> {
  return providers ??= {
    claude: new ClaudeProvider(),
    codex: new CodexProvider(),
    cursor: new CursorProvider(),
    opencode: new OpenCodeProvider(),
    acp: new AcpProvider(),
  };
}

/**
 * Central registry for resolving concrete provider implementations by id.
 */
export const providerRegistry = {
  listProviders(): IProvider[] {
    return Object.values(getProviders());
  },

  resolveProvider(provider: string): IProvider {
    const key = provider as LLMProvider;
    const resolvedProvider = getProviders()[key];
    if (!resolvedProvider) {
      throw new AppError(`Unsupported provider "${provider}".`, {
        code: 'UNSUPPORTED_PROVIDER',
        statusCode: 400,
      });
    }

    return resolvedProvider;
  },
};
