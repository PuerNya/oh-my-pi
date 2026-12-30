/** Undeployed previews use origin-relative links rather than claiming the upstream domain. */
export const SITE = import.meta.env.VITE_SITE_URL ? new URL(import.meta.env.VITE_SITE_URL).origin : '';

/** The parent product site and its legal pages. */
export const STENCIL_URL = 'https://stencil.so';

/** omp's source repository. */
export const GITHUB_URL = 'https://github.com/PuerNya/oh-my-pi';

/** Invite to the omp community Discord. */
export const DISCORD_URL = 'https://discord.gg/4NMW9cdXZa';
