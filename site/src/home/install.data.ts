import type { InstallMethod } from '@stencil-hq/ui';

/** The five ways to install omp, with the tabs and hints of the original install block. */
export const INSTALL_METHODS: InstallMethod[] = [
   {
      id: 'curl',
      label: 'curl',
      command: 'curl -fsSL https://raw.githubusercontent.com/PuerNya/oh-my-pi/main/scripts/install.sh | sh',
      hint: 'macOS · Linux · gh',
   },
   { id: 'brew', label: 'brew', command: 'brew install can1357/tap/omp', hint: 'macOS · Linux' },
   {
      id: 'bun',
      label: 'bun',
      command: 'bun install -g @oh-my-pi/pi-coding-agent',
      hint: 'upstream',
   },
   {
      id: 'ps1',
      label: 'ps1',
      command: 'irm https://raw.githubusercontent.com/PuerNya/oh-my-pi/main/scripts/install.ps1 | iex',
      hint: 'Windows · gh',
   },
   {
      id: 'mise',
      label: 'mise',
      command: 'mise use -g github:can1357/oh-my-pi',
      hint: 'pinned versions',
   },
];
