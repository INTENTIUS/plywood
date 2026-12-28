/** A GitLab job's block without the lines that end it when a variable that starts a machine reaches it, which name that variable and use it for nothing. */
export const withoutStartGuard = (block: string): string => block.replace(/^( *)- \|-?\n\1  chant_start=[^]*?\n\1  fi\n/m, "");
