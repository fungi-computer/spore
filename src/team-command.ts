import { z } from "zod";
import {
  launchPlatformBrowser,
  platformBrowserAvailable,
  signInFungiAccount,
  signInFungiAccountWithDeviceCode,
  type PrivateLocalConfigRoot,
} from "@fungi.computer/truffle";
import type { WhistleContribution } from "@fungi.computer/whistle";
import { connectFolderTeam, type FolderService } from "./folder-team.js";

// The palette runs a command with no arguments at all.
const teamArguments = z
  .strictObject({ handle: z.string().min(1).optional() })
  .prefault({});

/** `/team`: a person's door into the same action as `fungi team`. */
export function teamSlashCommand(
  root: string,
  service: FolderService,
  configRoot: PrivateLocalConfigRoot,
): WhistleContribution["commands"][number] {
  return {
    id: "team",
    title: "Connect this folder to a Team",
    category: "Settings",
    description:
      "Sign in if needed and choose the Team this folder's Agents use.",
    projections: {
      palette: {},
      help: {},
      slash: {
        aliases: ["team"],
        consumesDraft: true,
        arguments: {
          hint: "[handle]",
          text: { field: "handle", arguments: {} },
        },
      },
    },
    handler: async ({ interaction, arguments: input }) => {
      // An Agent's execution carries no interaction, so it cannot run this.
      if (interaction === undefined)
        throw new Error("Connecting a Team needs a person.");
      const { handle } = teamArguments.parse(input);
      const { signal } = interaction;
      const line = await interaction.run(() =>
        connectFolderTeam({
          root,
          handle,
          service,
          configRoot,
          signal,
          host: {
            signIn: async (issuer, saved) => {
              const options = {
                configRoot,
                credentialPath: configRoot.credentialPath,
                signal,
                deferPayer: true,
              };
              if (!saved.device && platformBrowserAvailable())
                await signInFungiAccount(issuer, {
                  ...options,
                  openBrowser: (url) => {
                    interaction.notify({ type: "handoff", url: url.href });
                    launchPlatformBrowser(url, configRoot);
                  },
                });
              else
                await signInFungiAccountWithDeviceCode(issuer, {
                  ...options,
                  showDeviceCode: (code) => {
                    interaction.notify({
                      type: "handoff",
                      url: code.verificationUri,
                      code: code.userCode,
                    });
                  },
                });
            },
            pick: (teams, message) =>
              interaction.prompt({
                type: "choice",
                message: "Which Team?",
                summary: message,
                options: teams.map((team) => ({
                  value: team.teamId,
                  label: team.name,
                  description: team.handle,
                })),
              }),
          },
        }),
      );
      // Information, not success: the window stays silent about a success, and
      // a turn already running finishes on the Team it started with.
      interaction.notify({
        type: "info",
        message: `${line} Applies from your next turn.`,
      });
      return undefined;
    },
  };
}
