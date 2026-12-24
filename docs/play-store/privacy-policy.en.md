# Privacy policy of the Desk phone app

> A draft for the owner and a lawyer to check. Fill in everything in square brackets before you publish it, and remove this box.

Effective from: [DATE]

This policy covers the Desk app for Android (`app.desk2.mobile`). It also describes notifications on the iPhone, because they work differently. The Desk program for computers is a separate product.

## 1. Who is responsible for the data

Controller: [NAME OF THE CONTROLLER], [ADDRESS]
Privacy contact: [CONTACT E-MAIL]

## 2. The main points

- The app needs no account and has no ads.
- Chats, files and the picture of the screen travel between your phone and your computer over an encrypted connection. They do not reach our servers.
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

**iPhone.** Notifications may pass through our server and Apple. The server passes on the address that Apple gave the phone, the kind of event and the language, without the content of chats. It stores SHA-256 digests of the address and keys, counters and the date of last use, and removes them after 180 days without use. The provider of the server, Cloudflare, keeps request logs with IP addresses for a few days. Android does not use this server.

We do not sell data.

## 6. Legal basis and retention

We process data so that the app works the way you expect, and the data of the notification server also to protect it from abuse. Legal basis: [TO BE COMPLETED BY A LAWYER, for example Article 6(1)(b) and (f) of the GDPR].

We do not store the content of your chats. You control the data on the phone and the computer. The providers in section 5 have their own retention periods and may operate outside the European Economic Area.

## 7. How to delete data and withdraw access

1. In the app choose More → Remote and phone → Disconnect.
2. On the computer open Settings → Remote and phone in Desk and choose “Disconnect” next to this phone. Disconnecting on the phone alone does not remove it from the list on the computer.
3. Clear the data of the app in the Android settings, or uninstall it.
4. Delete the files you sent to the computer on the computer.

You can withdraw access to the camera, microphone and notifications in the settings of the phone. About data that we may hold, write to [CONTACT E-MAIL].

## 8. Your rights

You can ask for access to your data, its correction, deletion, restriction or transfer, and you can object to its processing. You can also complain to a supervisory authority; in Poland this is the President of the Personal Data Protection Office.

## 9. Children

The app is meant for adults.

## 10. Changes

We will publish a new version of this policy on this page with a new date.

---

> **Once built.** The sentences below are not part of the policy yet, because version 2.0.10 does not have these features. Put them in the places named here only together with the version that has the demo and reporting, and remove this part. The sentences about reports assume option A (the Desk server, 90 days); another choice changes them.
>
> **To section 2, after the sentence about chats and files.** The exception is an AI answer that you report yourself (section 5).
>
> **To section 3, a new paragraph.** **The demo without a computer.** You can look at the app with made-up data. The demo works only on the phone: it does not connect to the network and does not save what you do in it. If you change the language or the theme in it, that setting stays in the app.
>
> **To section 5, a new paragraph.** **Reporting an AI answer.** When you report an answer, our server receives: the reason, your description, the name of the agent and the model, the version of the app and the system of the phone, and the text of the answer unless you turn it off. You see the whole text before it is sent, and nothing leaves without your confirmation. We read reports to check and limit improper answers. We do not attach an identifier of the phone. The provider of the server, Cloudflare, keeps request logs with IP addresses for a few days.
>
> **In section 5, the paragraph “iPhone”.** Change the last sentence to: Android uses this server only for reports of AI answers.
>
> **To section 6, instead of “We do not store the content of your chats”.** We do not store the content of your chats, except for the answers that you report yourself. We delete reports after 90 days.
