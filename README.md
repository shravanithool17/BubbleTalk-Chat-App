# BubbleTalk

BubbleTalk is a real-time chat app I built with React, Node.js, Socket.IO and WebRTC. You can send messages, share photos, record voice notes, react with emojis and swipe to reply to specific messages. You can also start a video call directly from the chat and keep messaging while you talk.

**[Open the live app](https://bubbletalk-chat-app.vercel.app)** · [Run it locally](#run-it-locally) · [How calls work](#how-calls-work)

To try a call on your own, create two accounts and sign in to each from a different browser.

![A BubbleTalk conversation on desktop with a shared photo, a quoted reply, emoji reactions and a voice message, next to a sidebar of group and direct chats](docs/screenshots/desktop-chat.webp)

*Direct and group chats in the sidebar. The open chat has a photo, a quoted reply, reactions and a voice message.*

> The screenshots show the real app running locally with demo accounts, sample messages, and illustrated characters in place of camera feeds.

## See it in action

### Find someone and say hello

You don't need an existing chat or an invite. Search for a name, pick the person from the results, and send a message. If they're offline, it will be waiting when they come back.

<table>
  <tr>
    <th width="50%">Search by name</th>
    <th width="50%">Send the first message</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/mobile-user-search.webp" width="300" alt="Phone view of BubbleTalk with 'arjun' typed in the search box and Arjun Rao in the results"></td>
    <td align="center"><img src="docs/screenshots/mobile-first-message.webp" width="300" alt="Phone view of a new chat where Tara introduces herself and Arjun replies"></td>
  </tr>
  <tr>
    <td valign="top">The chat list fills the screen on a phone.</td>
    <td valign="top">Opening a chat replaces the list; the X goes back to it.</td>
  </tr>
</table>

### Video call

An incoming call takes over the screen on any page of the app and plays a ringtone. Your camera and microphone stay off until you accept.

<table>
  <tr>
    <th width="50%">Incoming call</th>
    <th width="50%">Connected</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/mobile-incoming-call.webp" width="300" alt="Full-screen incoming video call from Maya Iyer with Decline and Accept buttons"></td>
    <td align="center"><img src="docs/screenshots/mobile-video-call.webp" width="300" alt="Connected video call with the other person in the main view, a small self-preview in the corner, and microphone, camera and end-call buttons"></td>
  </tr>
  <tr>
    <td valign="top">See who's calling, then accept or decline.</td>
    <td valign="top">The other person fills the main view, with your preview in the corner.</td>
  </tr>
</table>

### Keep chatting during a call

![A BubbleTalk chat on desktop with the ongoing video call minimized to a small window in the lower right corner](docs/screenshots/desktop-minimized-call.webp)

*Minimize the call to keep messaging. Audio and video continue in the small window.*

## What you can do

**Message people**
- Chat one to one or in groups with a name and picture.
- See who's online, and when someone is typing in a direct chat.
- Reply to a specific message by swiping right on it, or with the reply button on desktop. Tap the quote to jump to the original.
- React with an emoji, edit your messages, or delete them.
- Get an unread count, a sound and an in-app alert for new messages.

**Share more than text**
- Send photos, which are resized in the browser before upload.
- Record and send voice messages.
- Pick emoji and stickers, or search GIFs through GIPHY.

**Call**
- Start a one-to-one video call from a chat or from your call history.
- Mute your microphone, turn off your camera, or minimize the call.
- Get a browser notification for a call when BubbleTalk is open in a background tab on desktop. You turn this on yourself in Settings or the sidebar.
- See completed, missed, declined, cancelled and failed calls with their durations. Deleting an entry only removes it from your own history.

**Make it yours**
- Choose from 32 themes and set a profile picture.

## How calls work

A call uses two separate paths: one to arrange it and one to carry it.

1. **Socket.IO arranges the call.** It delivers the ring, accept, decline and hang-up events. It also passes along the connection details the two browsers need to reach each other. This is called signaling.
2. **WebRTC carries the audio and video.** Once connected, media travels directly between the two browsers when their networks allow it. BubbleTalk's server doesn't receive or record it.
3. **Cloudflare TURN is the backup route.** Some mobile, office and shared networks block direct connections. When TURN is configured and no direct path works, WebRTC can send the encrypted media through a Cloudflare relay. The backend creates temporary credentials for each request, so the Cloudflare API token never reaches the browser.

```mermaid
sequenceDiagram
    participant A as Caller's browser
    participant S as BubbleTalk server
    participant B as Receiver's browser

    A->>S: call:initiate
    S->>B: call:incoming
    Note over B: Rings for up to 30 seconds
    B->>S: call:accept
    S->>A: call:accepted
    A->>S: Offer and network candidates
    S->>B: Offer and network candidates
    B->>S: Answer and network candidates
    S->>A: Answer and network candidates
    A-->>B: Audio and video over WebRTC
    Note over A,B: Direct if possible, through TURN if not
```

### If the connection drops

A connected call isn't limited to 45 seconds. That limit is a recovery window, and it starts only when a call that was already connected loses its connection.

- Both people see **Reconnecting…**, even if the call is minimized.
- If the connection comes back within 45 seconds, the call continues and the window is cancelled.
- If it doesn't, the call ends for both people with a message explaining why.
- If the connection drops again later, a new 45-second window starts.

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser"]
        UI["React and Zustand"]
        RTC["WebRTC"]
    end
    subgraph Backend["Node.js server"]
        API["Express API"]
        WS["Socket.IO"]
    end
    UI -->|"HTTPS with JWT"| API
    UI <-->|"Live events and call signaling"| WS
    UI -->|"GIF search"| GIPHY["GIPHY"]
    API --> DB[("MongoDB")]
    WS -->|"Call history"| DB
    API -->|"Photos and voice messages"| CDN["Cloudinary"]
    API -->|"Temporary call credentials"| TURN["Cloudflare TURN"]
    RTC <-->|"Direct media"| PEER["Other person's browser"]
    RTC <-.->|"Relayed media"| TURN
    TURN <-.-> PEER
```

| Part | Built with |
|---|---|
| Frontend | React 19, Vite 8, Zustand 5, React Router 7, Tailwind CSS 3, daisyUI 4 |
| Backend | Node.js, Express 5, Socket.IO 4, Mongoose 9 |
| Data and media | MongoDB, Cloudinary |
| Sign-in | JWT and bcryptjs |
| Calls | WebRTC, with STUN and TURN |
| Hosting | Vercel for the frontend, Render for the backend |

When you send a message, the backend uploads any photo or recording to Cloudinary and saves the message in MongoDB. It then delivers the message to the other person over Socket.IO.

<details>
<summary>Data model</summary>

```mermaid
erDiagram
    USER ||--o{ MESSAGE : sends
    USER ||--o{ GROUP : administers
    USER }o--o{ GROUP : joins
    GROUP ||--o{ MESSAGE : contains
    MESSAGE |o--o{ MESSAGE : "is replied to by"
    USER ||--o{ CALL : takes_part_in

    USER {
        ObjectId _id
        string email
        string fullName
        string password "bcrypt hash"
        string profilePic
    }
    GROUP {
        ObjectId _id
        string name
        string groupPic
        ObjectId admin
        ObjectId[] members
    }
    MESSAGE {
        ObjectId _id
        ObjectId senderId
        ObjectId receiverId "direct messages"
        ObjectId groupId "group messages"
        string text
        string image
        string audio
        object[] reactions
        boolean isEdited
        ObjectId replyTo
        object replyDetails "quoted preview"
    }
    CALL {
        ObjectId _id
        string callId
        ObjectId callerId
        ObjectId recipientId
        string status
        date startedAt
        date connectedAt
        date endedAt
        number durationSeconds
        ObjectId[] deletedBy "hidden for these users"
    }
```

</details>

<details>
<summary>Project structure</summary>

```text
backend/
  src/
    controllers/   auth, messages, groups and call history
    lib/           Socket.IO, call signaling, database, Cloudinary
    middleware/    JWT check for protected routes
    models/        user, message, group, call
    routes/        REST routes, including TURN credentials
  test/            user search, call signaling and TURN tests
frontend/
  src/
    components/    chat, sidebar, media picker
      calls/       call screen, call history, notification prompt
    lib/           WebRTC, ringtone, notifications, API client
    pages/         home, calls, profile, settings, sign-in, sign-up
    store/         Zustand stores for sign-in, chats, calls, themes
  test/            chat, call and alert tests
docs/screenshots/  images used in this README
```

</details>

<details>
<summary>API routes</summary>

Every route needs a signed-in user except sign-up, login, logout and the health check.

| Method | Path | What it does |
|---|---|---|
| `POST` | `/api/auth/signup` | Create an account |
| `POST` | `/api/auth/login` | Sign in |
| `POST` | `/api/auth/logout` | Clear the session cookie |
| `GET` | `/api/auth/check` | Get the signed-in user |
| `PUT` | `/api/auth/update-profile` | Change your profile picture |
| `GET` | `/api/messages/users` | List people you've chatted with, newest first |
| `GET` | `/api/messages/search?query=` | Find people by name or exact email |
| `GET` | `/api/messages/:id` | Load your chat with a user |
| `POST` | `/api/messages/send/:id` | Send a direct message |
| `PUT` | `/api/messages/react/:id` | Add, change or remove a reaction |
| `PUT` | `/api/messages/edit/:id` | Edit your message |
| `DELETE` | `/api/messages/:id` | Delete your message |
| `POST` | `/api/groups/create` | Create a group |
| `GET` | `/api/groups` | List your groups |
| `GET` | `/api/groups/:groupId/messages` | Load group messages |
| `POST` | `/api/groups/:groupId/send` | Send a group message |
| `GET` | `/api/calls` | Load your call history |
| `DELETE` | `/api/calls` | Clear your call history |
| `DELETE` | `/api/calls/:id` | Delete one entry from your call history |
| `GET` | `/api/calls/ice` | Get STUN and TURN servers for a call |
| `GET` | `/health` | Check that the server is running |

</details>

<details>
<summary>Socket.IO events</summary>

The server checks the user's JWT before accepting a socket connection.

| Direction | Events |
|---|---|
| Browser to server | `typing`, `stopTyping` |
| Server to browser | `socketIdentity`, `getOnlineUsers`, `userTyping`, `userStopTyping`, `newMessage`, `newGroupMessage`, `groupCreated`, `messageReaction`, `messageEdited`, `messageDeleted` |
| Calls, browser to server | `call:initiate`, `call:accept`, `call:reject`, `call:cancel`, `call:end`, `call:resume` |
| Calls, server to browser | `call:incoming`, `call:accepted`, `call:ended`, `call:resumed`, `call:history-updated` |
| Calls, both ways | `call:offer`, `call:answer`, `call:ice-candidate`, `call:connected` |

</details>

## Run it locally

You'll need:

- Node.js 20.19 or later in the 20.x line, or 22.12 or later
- A MongoDB database, either local or on Atlas
- A Cloudinary account for photos, voice messages, and profile and group pictures

**1. Get the code**

```bash
git clone https://github.com/shravanithool17/BubbleTalk-Chat-App.git
cd BubbleTalk-Chat-App
```

**2. Start the backend**

```bash
cd backend
npm install
cp .env.example .env
```

Fill in `backend/.env`:

```env
PORT=5001
MONGODB_URI=your_mongodb_connection_string
MONGODB_DB_NAME=bubbletalk
JWT_SECRET=a_long_random_string
NODE_ENV=development
CLIENT_URL=http://localhost:5173

CLOUDINARY_CLOUD_NAME=your_cloudinary_cloud_name
CLOUDINARY_API_KEY=your_cloudinary_api_key
CLOUDINARY_API_SECRET=your_cloudinary_api_secret

STUN_URLS=stun:stun.l.google.com:19302
TURN_KEY_ID=
TURN_KEY_API_TOKEN=
METERED_TURN_API_KEY=
TURN_URLS=
TURN_SECRET=
```

Leave the TURN values empty for calls between browsers on the same computer. That includes clearing the example `TURN_URLS` and `TURN_SECRET` values that come with `.env.example`.

```bash
npm run dev
```

**3. Start the frontend** in a second terminal, from the project folder:

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Open <http://localhost:5173>. The example file already points the frontend to `http://localhost:5001`.

Browsers only allow camera and microphone access on `localhost` or over HTTPS, so opening your computer's IP address from a phone won't be enough to test calls.

### Environment variables

**Backend (`backend/.env`)**

| Variable | Needed? | What it's for |
|---|---|---|
| `MONGODB_URI` | Yes | MongoDB connection string |
| `MONGODB_DB_NAME` | No | Database name; overrides the one in the connection string |
| `JWT_SECRET` | Yes | Signs login sessions |
| `CLIENT_URL` | For your own domain | Frontend address allowed to use the API, without a trailing slash |
| `CLIENT_URLS` | No | Comma-separated list, used instead of `CLIENT_URL` |
| `NODE_ENV` | Yes | `development` locally, `production` when deployed |
| `PORT` | No | Defaults to `5001` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | For uploads | Photos, voice messages, and profile and group pictures |
| `STUN_URLS` | No | Comma-separated STUN servers; not used when Cloudflare or Metered is set |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | For Cloudflare TURN | Set both or neither |
| `METERED_TURN_API_KEY` | No | Metered TURN, used only when neither Cloudflare value is set |
| `TURN_URLS`, `TURN_SECRET` | No | Your own TURN server, used only without Cloudflare or Metered |

If you use Metered, change the Metered address in `backend/src/routes/call.route.js` to your own.

**Frontend (`frontend/.env`)**

| Variable | What it's for |
|---|---|
| `VITE_BACKEND_URL` | Backend address, such as `http://localhost:5001` |

Never commit a `.env` file, and keep every TURN and Cloudinary secret on the backend.

### Tests

```bash
cd backend
npm test

cd ../frontend
npm test
npm run build
```

## Deploy your own copy

**Backend on Render:** create a Web Service with `backend` as the root directory, `npm install` as the build command and `npm start` as the start command. Add the backend variables, set `NODE_ENV=production`, and set `CLIENT_URL` to your frontend address.

**Frontend on Vercel:** import the repository with `frontend` as the root directory and the Vite preset. Set `VITE_BACKEND_URL` to your backend address, then deploy.

For calls between different networks, set up Cloudflare TURN on the backend too.

## Current limitations

- **Notifications need BubbleTalk to be open.** Nothing arrives when the app is closed. Browser notifications also don't work on Android, even while it's open.
- **Calls are one to one.** There are no group calls.
- **Real-device testing isn't finished.** I've tested calls, reconnection and mobile layouts in desktop Chrome with simulated cameras and a local relay. I haven't confirmed a full call between two real phones, or one through the live Cloudflare relay.
- **Phone screens don't have the photo button yet.** Stickers, GIFs and voice messages do work there.
- **Group updates aren't fully live.** New messages appear immediately, but other members may need to reopen the chat to see reactions, edits and deletions. You also can't change a group after creating it.
- **Messages aren't end-to-end encrypted.** They're stored in the app's database.

## Contributing

Issues and pull requests are welcome. For a larger change, please open an issue first so we can talk it through.

## License

The backend package lists the ISC license. A `LICENSE` file hasn't been added yet.

Built by [Shravani Thool](https://github.com/shravanithool17).
