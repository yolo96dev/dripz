export type PolicyKey = "terms" | "privacy" | "rules";
type Section = { title: string; paragraphs?: readonly string[]; bullets?: readonly string[] };
type Policy = { title: string; sections: readonly Section[] };

export const policyLinks: readonly { key: PolicyKey; label: string }[] = [
  { key: "terms", label: "Terms" },
  { key: "privacy", label: "Privacy" },
  { key: "rules", label: "Rules" },
];

export const policies: Record<PolicyKey, Policy> = {
  terms: {
    title: "Terms of Service",
    sections: [
      { title: "Eligibility", paragraphs: [
        "By using DRIPZ, you agree to these Terms and the Platform Rules. You must be at least 18 years old, or older where the applicable law requires, and legally eligible to participate in your location. Do not circumvent access or eligibility restrictions."
      ] },
      { title: "Wallets and transactions", paragraphs: [
        "You are responsible for securing your wallet, verifying transaction details and selecting the correct network. Never share private keys or recovery phrases. Confirmed blockchain transactions are generally irreversible; network fees and account rent may apply, including fees for failed transactions."
      ] },
      {
        title: "Games, Rewards & Fairness", paragraphs: [
        "DRIPZ utilizes verifiable randomness and public blockchain records to provide transparent game outcomes. Players can check supported game results against available finalized blockchain and archive evidence. Missing evidence is not a passed check. Game outcomes are determined by the applicable smart contract logic and randomness mechanisms. Provable fairness does not guarantee winnings or eliminate the risks associated with participation.",

        "Game entries, outcomes, fees and reward eligibility are governed by the applicable smart contract rules and confirmed network records. No winnings or returns are guaranteed.",

        "Participation involves financial risk, including the potential loss of your entire wager. Play responsibly, set personal limits and never chase losses."
      ]
      },
      { title: "Fair use and availability", paragraphs: [
        "Do not exploit vulnerabilities, manipulate games, abuse rewards or evade restrictions. DRIPZ may restrict access for rule violations or security concerns, or suspend affected features during maintenance or outages. Software, networks and third-party services may fail or display delayed information. Nothing in these Terms removes rights that cannot lawfully be limited."
      ] },
      { title: "Content and changes", paragraphs: [
        "Original DRIPZ content is protected by applicable intellectual property rights; third-party content remains subject to its owners’ rights. Users are responsible for the content they share on DRIPZ and must have the necessary rights to share it. DRIPZ may display, store, moderate or remove user-submitted content to operate the platform and enforce its rules. These Terms may be updated to reflect platform changes or applicable legal requirements."
      ] },
      
    ],
  },
  privacy: {
    title: "Privacy Policy",
    sections: [
      { title: "Information processed", paragraphs: [
        "DRIPZ processes public wallet addresses, authentication sessions, profile information, game and transaction records, referral activity, chat messages, mute preferences and moderation records. Technical infrastructure may also process IP addresses, browser information and request or security logs."
      ] },
      { title: "How it is used", paragraphs: [
        "Information supports account authentication, platform features, transaction and reward tracking, moderation, security, service reliability and applicable legal obligations. Authorized staff may review information relevant to these purposes."
      ] },
      { title: "Public records and service providers", paragraphs: [
        "Public blockchain transactions and account data are accessible to others; removing a website profile does not erase blockchain records. Published profile and chat content may be visible to other users.",
        "Hosting, Supabase, RPC services, wallet providers and external image hosts may process information needed for their services. Their own privacy policies may apply. Information may also be disclosed where required by law."
      ] },
      { title: "Storage and security", paragraphs: [
        "Browser storage may retain login sessions and preferences. Off-chain records may be retained for service operation, security, dispute resolution and applicable legal requirements. No online service can guarantee absolute security. Do not share recovery phrases, private keys or sensitive personal information."
      ] },
      { title: "Your privacy rights", paragraphs: [
        "Subject to applicable law, users may request access to, correction of, or deletion of their personal information. DRIPZ may require verification of wallet ownership before processing such requests. Information recorded on public blockchains cannot be modified or deleted by DRIPZ. Certain off-chain information may be retained for security, operational or legal purposes. This Privacy Policy may be updated to reflect changes in our data practices or legal requirements."
      ] },
    ],
  },
  rules: {
    title: "Platform Rules",
    sections: [
      { title: "Respect other players", bullets: [
        "No harassment, threats, hate speech, impersonation or sharing private information.",
        "No spam, scams, phishing, malicious links or unauthorized advertising.",
        "Never request another player’s wallet credentials."
      ] },
      { title: "Play fairly", bullets: [
        "No exploiting bugs, manipulating outcomes, colluding or abusing rewards or referrals.",
        "No unauthorized automation or evasion of eligibility and access restrictions.",
        "Follow the applicable game and reward requirements. Report vulnerabilities privately."
      ] },
      { title: "Moderation", bullets: [
        "Owner: manages staff, moderation and reviews or reverses actions.",
        "Admin: may warn users, remove messages, temporarily mute or temporarily or permanently ban users from chat.",
        "Moderator: may warn users, remove messages and temporarily mute users."
      ], paragraphs: [
        "Staff roles are assigned to wallets, and staff must provide a reason for logged moderation actions. Do not evade restrictions. Authorized staff may review or reverse decisions."
      ] },
      { title: "Personal mutes", paragraphs: [
        "Personal mutes hide a player’s chat messages only for you. Manage or remove them from your profile."
      ] },
    ],
  },
};
