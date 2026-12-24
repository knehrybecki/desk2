# Privacy policy of the Desk phone app

Effective from: 24 December 2026

This policy covers the Desk phone app (on Android `app.desk2.mobile`) and signing up for its tests. Where the iPhone works differently from Android, we say so. The Desk program for computers is a separate product.

## 1. Who is responsible for the data

The controller is a private person, the maker of the app: [NAME OF THE CONTROLLER]
Privacy contact: [CONTACT E-MAIL]

## 2. The main points

- The app needs no account and has no ads.
- Chats, files and the picture of the screen travel between your phone and your computer over an encrypted connection. They do not reach our servers. The exception is an AI answer that you report yourself (section 5).
- The AI agents run on your computer. It is the computer that sends the content of chats to the AI services you choose there.
- The providers described in section 5 also use some technical data.

## 3. What the app can access

**Camera.** It scans the QR code on your computer and takes a photo that you want to send to an agent. The QR code is read on the phone. The camera picture used for scanning is not saved or sent.

**Microphone and speech recognition.** They work during dictation and live calls, after you tap. The speech recognition service set on your phone, for example the one from Google, turns speech into text. It may send the sound to the servers of its provider, under that provider's terms. The app receives the text from it. In a live call and while you control the screen, it sends the text to your computer at once; when you dictate a message, only after you send it. Desk does not save recordings. The text-to-speech engine of your phone reads the agent's answers aloud. It receives the text of the answers and works under the terms of its provider.

**Photos and files.** The app sees only those you pick. It sends them to your computer, where they are saved in the Desk folder. A working copy may stay in the cache of the app on the phone.

**Clipboard.** The app reads the clipboard of the phone only when you choose to send it to the computer.

**Notifications.** On Android the phone gets them directly from your computer. For this the app keeps a connection in the background, also after the phone restarts, and shows a permanent notification. Notifications about agents have a general text. A notification about a call from an agent may contain its title and reason.

**Screen lock.** Before it unlocks the computer, and when you reject a request from a notification, the phone checks that it is you. The system of the phone does this. The app gets only the result, never your fingerprint, face or code.

**Password of the computer.** If you unlock the computer from the phone, the password travels over the encrypted connection. The app does not save it.

**The demo without a computer.** You can look at the app with made-up data. The demo works only on the phone: it does not connect to the network and does not save what you do in it. If you change the language or the theme in it, that setting stays in the app.

## 4. What is saved on the phone

- the key by which the computer recognises this phone,
- the address of the paired computer, its name and the network details needed to wake it,
- up to 32 latest bot replies for each computer,
- settings: language, theme and notifications,
- the latest general notifications from an ntfy server, if you use one.

This data is encrypted with a key from the Android system keystore and does not go into the backup of the phone. “Disconnect” removes the address and details of the computer and ends the background connection. The key of the phone, bot replies and settings stay until you clear the data of the app or uninstall it.

## 5. Who else receives data

**The iroh network (operator: n0).** It helps the phone and the computer find each other. The operator receives a random identifier of the phone and the server through which it can be reached, and sees the IP address when it connects. When a direct connection is not possible, the encrypted data passes through a relay server. The relay cannot read the content. If you set your own relay server on the computer, the computer uses that one.

**Google ML Kit.** This library reads the QR code on the phone. According to Google it collects data for diagnostics and usage analytics: device model, system and app version, an installation identifier, performance and errors. We do not receive this data.

**The speech service of your phone.** See section 3.

**An ntfy server.** Only if you set one up yourself. The app downloads general notifications from it, and its operator sees the IP address of the phone.

**GitHub.** Only in the app downloaded from GitHub, not from the Play Store. When you choose “Check for updates”, the app asks GitHub for the newest version, and GitHub sees the IP address of the phone.

**AI services.** Your computer passes what you send to agents to the AI services set up in Desk. The terms of those services apply.

**Reporting an AI answer.** When you report an answer, our server receives: the reason, your description, the name of the agent and the model, the version of the app and the system of the phone, and the text of the answer unless you turn it off. You see the whole text before it is sent, and nothing leaves without your confirmation. We attach only a random number of the report, so that it is not saved twice, and no identifier of the phone. We read reports to check and limit improper answers. So that nobody can block reporting for others, the server counts the reports from one IP address. It keeps only a digest of that address, apart from the reports, and deletes it after the end of the day. The provider of the server, Cloudflare, keeps request logs with IP addresses for a few days.

**iPhone.** Notifications may pass through our server and Apple. The server passes on the address that Apple gave the phone, the kind of event and the language, without the content of chats. It stores SHA-256 digests of the address and keys, counters and the date of last use, and removes them after 180 days without use. The provider of the server, Cloudflare, keeps request logs with IP addresses for a few days. Android uses this server only for reports of AI answers.

**Joining the Android test.** If you sign up with our Google Form, we receive your e-mail address and add it to the list of testers in Google Play. We use it only for testing the app.

**The stores.** Google Play and TestFlight work under the terms of Google and Apple. They may pass on to us crash reports, install statistics and the feedback you send.

**Messages to us.** When you write to us, we receive your e-mail address and the content of the message. Google runs the mailbox.

We do not sell data, and we do not use it for advertising or profiling.

## 6. Legal basis and retention

- **Notifications on the iPhone:** we pass them on so that a feature you use works (Article 6(1)(b) of the GDPR). We delete the digests and counters after 180 days without use.
- **Protecting the server from abuse:** our legitimate interest in a server that works (Article 6(1)(f) of the GDPR). We delete the digest of the IP address kept with reports after the end of the day.
- **Reports of AI answers:** our legitimate interest in finding and limiting improper answers (Article 6(1)(f) of the GDPR). We delete reports after 90 days.
- **Joining a test:** your consent (Article 6(1)(a) of the GDPR). We delete the address when the tests end, or earlier if you ask.
- **Crashes, statistics and feedback from the stores:** our legitimate interest in fixing the app (Article 6(1)(f) of the GDPR). Google and Apple set how long this data is kept.
- **Messages to us:** our legitimate interest in being able to answer (Article 6(1)(f) of the GDPR). We delete them when the matter is closed and they are no longer needed.

Giving us data is voluntary. Without it, only the feature it concerns will not work. We do not store the content of your chats, except for the answers that you report yourself. You control the data on the phone and the computer.

The providers in section 5 may process data outside the European Economic Area, also in the USA. Cloudflare, Google and Apple describe the safeguards for such transfers in their terms, for example the standard contractual clauses approved by the European Commission.

## 7. How to delete data and withdraw access

1. In the app choose More → Remote and phone → Disconnect.
2. On the computer open Settings → Remote and phone in Desk and choose “Disconnect” next to this phone. Disconnecting on the phone alone does not remove it from the list on the computer.
3. Clear the data of the app in the Android settings, or uninstall it.
4. Delete the files you sent to the computer on the computer.

You can withdraw access to the camera, microphone and notifications in the settings of the phone. About data that we may hold, write to [CONTACT E-MAIL].

## 8. Your rights

You can ask for access to your data, its correction, deletion, restriction or transfer. You can object to processing that is based on a legitimate interest. You can withdraw your consent at any time; this does not affect what was done before. Write to [CONTACT E-MAIL], and we will answer within a month at the latest.

Reports of AI answers and the digests on the server do not contain your name or e-mail address. To find them, we may ask for details, for example the date and the text of a report.

You can also complain to a supervisory authority; in Poland this is the President of the Personal Data Protection Office.

## 9. Children

The app is meant for adults.

## 10. Changes

We will publish a new version of this policy on this page with a new date.
