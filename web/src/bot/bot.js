import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, EmbedBuilder, Events,
  GatewayIntentBits, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { config } from '../config.js';
import { col } from '../db.js';
import { discord } from '../services/bridge.js';
import { addMessage, getTicket, ticketByChannel, closeTicket } from '../services/tickets.js';
import { acceptApplication, getApplication, rejectApplication } from '../services/applications.js';
import {
  chooseCurrency, closePayoutTicket, getPayout, markPaid, rejectPayout, requestPayout,
} from '../services/payouts.js';
import { formatWpln, formatZl } from '../lib/tiers.js';

/**
 * Bot Discord:
 *  - zakłada prywatne kanały dla zgłoszeń i wypłat,
 *  - synchronizuje wiadomości kanał <-> strona,
 *  - przyciski dla administracji (akceptuj/odrzuć/wypłacono/zamknij),
 *  - komenda /tworcawyplac.
 * Wymaga włączonego "Message Content Intent" w Developer Portal.
 */

const PURPLE = 0x8b5cf6;
let client = null;

export async function startBot() {
  if (!config.discord.botToken || !config.discord.guildId) {
    console.warn('[bot] Brak DISCORD_BOT_TOKEN lub DISCORD_GUILD_ID - bot wyłączony, rozmowy będą tylko na stronie.');
    return;
  }
  client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  });

  client.once(Events.ClientReady, async (c) => {
    console.log(`[bot] Zalogowano jako ${c.user.tag}`);
    try {
      const guild = await c.guilds.fetch(config.discord.guildId);
      await guild.commands.set([
        new SlashCommandBuilder()
          .setName('tworcawyplac')
          .setDescription('Poproś o wypłatę zebranych głosów (program twórców)')
          .toJSON(),
      ]);
    } catch (err) {
      console.warn('[bot] Nie udało się zarejestrować komend:', err.message);
    }
    registerBridge();
  });

  client.on(Events.MessageCreate, (m) => onMessage(m).catch((err) => console.warn('[bot] wiadomość:', err.message)));
  client.on(Events.InteractionCreate, (i) => onInteraction(i).catch((err) => {
    console.warn('[bot] interakcja:', err.message);
    replyError(i, 'Coś poszło nie tak. Spróbuj ponownie.');
  }));
  client.on(Events.ChannelDelete, async (ch) => {
    const t = await ticketByChannel(ch.id);
    if (t && t.status === 'open') await col.tickets.updateOne({ _id: t._id }, { $set: { discordChannelId: null } });
  });

  await client.login(config.discord.botToken);
}

// ------------------------------------------------------------------ pomocnicze

async function guild() {
  return client.guilds.fetch(config.discord.guildId);
}

async function memberIsAdmin(userId) {
  if (config.discord.adminUserIds.includes(userId)) return true;
  try {
    const g = await guild();
    const m = await g.members.fetch(userId);
    if (m.permissions.has(PermissionFlagsBits.Administrator)) return true;
    return config.discord.adminRoleIds.some((r) => m.roles.cache.has(r));
  } catch {
    return false;
  }
}

function slug(text) {
  return String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-').slice(0, 80);
}

function actorOf(user) {
  return { id: user.id, name: user.globalName || user.username };
}

async function replyError(i, text) {
  if (!i?.isRepliable?.()) return;
  try {
    if (i.deferred || i.replied) await i.followUp({ content: `❌ ${text}`, ephemeral: true });
    else await i.reply({ content: `❌ ${text}`, ephemeral: true });
  } catch { /* ignoruj */ }
}

/** Przyciski pod kanałem zależnie od typu i stanu. */
async function controlsFor(ticket) {
  const rows = [];
  const link = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Otwórz na stronie')
    .setURL(`${config.baseUrl}/panel/rozmowa/${ticket._id}`);
  if (ticket.status === 'closed') return [new ActionRowBuilder().addComponents(link)];

  if (ticket.type === 'application') {
    const app = await getApplication(String(ticket.refId));
    const row = new ActionRowBuilder();
    if (app?.status === 'pending') {
      row.addComponents(
        new ButtonBuilder().setCustomId(`app:accept:${app._id}`).setStyle(ButtonStyle.Success).setLabel('Akceptuj').setEmoji('✅'),
        new ButtonBuilder().setCustomId(`app:reject:${app._id}`).setStyle(ButtonStyle.Danger).setLabel('Odrzuć').setEmoji('✖️'),
      );
    }
    row.addComponents(
      new ButtonBuilder().setCustomId(`close:${ticket._id}`).setStyle(ButtonStyle.Secondary).setLabel('Zamknij').setEmoji('🔒'),
      link,
    );
    rows.push(row);
  } else if (ticket.type === 'payout') {
    const p = await getPayout(String(ticket.refId));
    if (p?.status === 'awaiting_currency') {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`pay:zl:${p._id}`).setStyle(ButtonStyle.Primary)
          .setLabel(`Złotówki (${formatZl(p.quoteZl)})`).setEmoji('💵'),
        new ButtonBuilder().setCustomId(`pay:wpln:${p._id}`).setStyle(ButtonStyle.Primary)
          .setLabel(`wPLN (${formatWpln(p.quoteWpln)})`).setEmoji('🪙'),
      ));
    }
    const row = new ActionRowBuilder();
    if (p && ['awaiting_currency', 'pending'].includes(p.status)) {
      if (p.status === 'pending') {
        row.addComponents(new ButtonBuilder().setCustomId(`pay:paid:${p._id}`).setStyle(ButtonStyle.Success)
          .setLabel('Wypłacono').setEmoji('✅'));
      }
      row.addComponents(new ButtonBuilder().setCustomId(`pay:reject:${p._id}`).setStyle(ButtonStyle.Danger)
        .setLabel('Odrzuć').setEmoji('✖️'));
    } else {
      row.addComponents(new ButtonBuilder().setCustomId(`close:${ticket._id}`).setStyle(ButtonStyle.Secondary)
        .setLabel('Zamknij').setEmoji('🔒'));
    }
    row.addComponents(link);
    rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------------ most dla strony

function registerBridge() {
  discord.ready = true;

  discord.hasAdminRole = memberIsAdmin;

  discord.createTicketChannel = async (ticket, { title, intro, userId }) => {
    const g = await guild();
    const parent = ticket.type === 'payout' ? config.discord.payoutsCategoryId : config.discord.applicationsCategoryId;
    const user = await col.users.findOne({ _id: userId });
    const prefix = ticket.type === 'payout' ? 'wyplata' : 'zgloszenie';

    const overwrites = [
      { id: g.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: client.user.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.EmbedLinks],
      },
      ...config.discord.adminRoleIds.map((id) => ({
        id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles],
      })),
    ];
    let memberInGuild = false;
    try {
      await g.members.fetch(userId);
      memberInGuild = true;
      overwrites.push({
        id: userId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles],
      });
    } catch { /* użytkownika nie ma na serwerze - rozmowa tylko na stronie */ }

    const channel = await g.channels.create({
      name: `${prefix}-${slug(user?.mcName ?? user?.username ?? 'tworca')}`,
      type: ChannelType.GuildText,
      parent: parent || undefined,
      permissionOverwrites: overwrites,
      topic: `${title} • ${config.baseUrl}/panel/rozmowa/${ticket._id}`,
    });

    const embed = new EmbedBuilder()
      .setColor(PURPLE)
      .setTitle(title)
      .setDescription(intro.text)
      .setFooter({ text: 'Wiadomości z tego kanału widać też na stronie (i odwrotnie).' });
    for (const [name, value] of intro.fields ?? []) embed.addFields({ name, value: String(value).slice(0, 1024) || '-' });
    ticket.discordChannelId = channel.id;
    const controls = await channel.send({
      content: memberInGuild ? `<@${userId}>` : undefined,
      embeds: [embed],
      components: await controlsFor(ticket),
      allowedMentions: { users: memberInGuild ? [userId] : [] },
    });
    await col.tickets.updateOne({ _id: ticket._id }, { $set: { controlsMessageId: controls.id } });
    return channel.id;
  };

  discord.refreshTicketControls = async (ticket) => {
    const fresh = await getTicket(String(ticket._id));
    if (!fresh?.discordChannelId || !fresh.controlsMessageId) return;
    const channel = await client.channels.fetch(fresh.discordChannelId).catch(() => null);
    const msg = channel ? await channel.messages.fetch(fresh.controlsMessageId).catch(() => null) : null;
    if (msg) await msg.edit({ components: await controlsFor(fresh) });
  };

  discord.postToTicket = async (ticket, msg) => {
    const channel = await client.channels.fetch(ticket.discordChannelId).catch(() => null);
    if (!channel) return null;
    const fresh = await getTicket(String(ticket._id));
    let hook = null;
    try {
      if (fresh.webhookId) {
        hook = await client.fetchWebhook(fresh.webhookId, fresh.webhookToken).catch(() => null);
      }
      if (!hook) {
        hook = await channel.createWebhook({ name: 'HussMC Strona' });
        await col.tickets.updateOne({ _id: ticket._id }, { $set: { webhookId: hook.id, webhookToken: hook.token } });
      }
      const sent = await hook.send({
        content: msg.content,
        username: `${msg.authorName} • strona`.slice(0, 80),
        avatarURL: msg.authorAvatar ?? undefined,
        allowedMentions: { parse: [] },
      });
      return sent.id;
    } catch {
      const sent = await channel.send({ content: `**${msg.authorName}** (strona): ${msg.content}`, allowedMentions: { parse: [] } });
      return sent.id;
    }
  };

  discord.postSystemToTicket = async (ticket, { text }) => {
    const channel = await client.channels.fetch(ticket.discordChannelId).catch(() => null);
    if (channel) await channel.send({ embeds: [new EmbedBuilder().setColor(PURPLE).setDescription(text)] });
  };

  discord.closeTicketChannel = async (ticket) => {
    const channel = await client.channels.fetch(ticket.discordChannelId).catch(() => null);
    if (!channel) return;
    await channel.send({ embeds: [new EmbedBuilder().setColor(0x94a3b8)
      .setDescription('🔒 Rozmowa zamknięta. Kanał zniknie za 10 sekund. Historia zostaje na stronie.')] });
    setTimeout(() => channel.delete('Zamknięty tiket').catch(() => {}), 10_000);
  };
}

// ------------------------------------------------------------------ zdarzenia

async function onMessage(m) {
  if (!m.guildId || m.author.id === client.user.id) return;
  const ticket = await ticketByChannel(m.channelId);
  if (!ticket || ticket.status !== 'open') return;
  if (m.webhookId && m.webhookId === ticket.webhookId) return;
  if (m.author.bot) return;
  const parts = [m.content];
  for (const a of m.attachments.values()) parts.push(a.url);
  const content = parts.filter(Boolean).join('\n');
  if (!content) return;
  await addMessage(ticket, {
    id: m.author.id,
    name: m.member?.displayName ?? m.author.globalName ?? m.author.username,
    avatar: m.author.displayAvatarURL({ size: 64 }),
    staff: m.author.id !== ticket.userId && await memberIsAdmin(m.author.id),
  }, 'discord', content, { discordMessageId: m.id });
}

async function onInteraction(i) {
  if (i.isChatInputCommand() && i.commandName === 'tworcawyplac') {
    await i.deferReply({ ephemeral: true });
    try {
      const { ticket } = await requestPayout(i.user.id, 'discord');
      const fresh = await getTicket(String(ticket._id));
      await i.editReply(fresh?.discordChannelId
        ? `✅ Założyłem kanał wypłaty: <#${fresh.discordChannelId}>. Wybierz tam walutę.`
        : `✅ Wypłata utworzona. Dokończ na stronie: ${config.baseUrl}/panel/rozmowa/${ticket._id}`);
    } catch (err) {
      const linked = await col.users.findOne({ _id: i.user.id });
      await i.editReply(`❌ ${err.message}${linked ? '' : `\nZaloguj się najpierw na ${config.baseUrl}`}`);
    }
    return;
  }

  if (i.isModalSubmit()) {
    const [kind, action, id] = i.customId.split(':');
    if (!(await memberIsAdmin(i.user.id))) return replyError(i, 'Tylko administracja.');
    const reason = i.fields.getTextInputValue('reason')?.trim() ?? '';
    await i.deferReply({ ephemeral: true });
    if (kind === 'app' && action === 'reject') await rejectApplication(id, actorOf(i.user), 'discord', reason);
    if (kind === 'pay' && action === 'reject') await rejectPayout(id, actorOf(i.user), 'discord', reason);
    await i.editReply('Gotowe.');
    return;
  }

  if (!i.isButton()) return;
  const [kind, action, id] = i.customId.split(':');

  try {
    if (kind === 'close') {
      if (!(await memberIsAdmin(i.user.id))) return replyError(i, 'Tylko administracja może zamknąć rozmowę.');
      const ticket = await getTicket(action);
      if (!ticket) return replyError(i, 'Nie ma takiej rozmowy.');
      await i.deferReply({ ephemeral: true });
      if (ticket.type === 'payout') await closePayoutTicket(ticket, actorOf(i.user));
      else await closeTicket(ticket, actorOf(i.user).name);
      await i.editReply('Zamknięto.');
      return;
    }

    if (kind === 'app') {
      if (!(await memberIsAdmin(i.user.id))) return replyError(i, 'Tylko administracja.');
      if (action === 'accept') {
        await i.deferReply({ ephemeral: true });
        await acceptApplication(id, actorOf(i.user), 'discord');
        await i.editReply('Zaakceptowano.');
      } else if (action === 'reject') {
        await i.showModal(reasonModal(`app:reject:${id}`, 'Odrzucenie zgłoszenia'));
      }
      return;
    }

    if (kind === 'pay') {
      const payout = await getPayout(id);
      if (!payout) return replyError(i, 'Nie ma takiej wypłaty.');
      if (action === 'zl' || action === 'wpln' || action === 'zlok') {
        if (i.user.id !== payout.userId) return replyError(i, 'Walutę wybiera twórca.');
        if (action === 'zl') {
          await i.reply({
            ephemeral: true,
            content: 'Wypłata w złotówkach jest dla osób pełnoletnich albo za zgodą rodzica lub opiekuna.',
            components: [new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId(`pay:zlok:${id}`).setStyle(ButtonStyle.Success)
                .setLabel('Jestem pełnoletni / mam zgodę rodzica'),
            )],
          });
          return;
        }
        await i.deferReply({ ephemeral: true });
        const label = await chooseCurrency(id, i.user.id, action === 'wpln' ? 'wpln' : 'zl', action === 'zlok');
        await i.editReply(`Wybrano: ${label}.`);
        return;
      }
      if (!(await memberIsAdmin(i.user.id))) return replyError(i, 'Tylko administracja.');
      if (action === 'paid') {
        await i.deferReply({ ephemeral: true });
        await markPaid(id, actorOf(i.user), 'discord');
        await i.editReply('Oznaczono jako wypłacone.');
      } else if (action === 'reject') {
        await i.showModal(reasonModal(`pay:reject:${id}`, 'Odrzucenie wypłaty'));
      }
    }
  } catch (err) {
    await replyError(i, err.message);
  }
}

function reasonModal(customId, title) {
  return new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('reason').setLabel('Powód (widoczny dla twórcy)')
        .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500),
    ),
  );
}
