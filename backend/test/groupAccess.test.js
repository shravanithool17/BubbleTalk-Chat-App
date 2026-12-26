import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import mongoose from "mongoose";
import { createGroup, getGroupMessages, getUserGroups } from "../src/controllers/group.controller.js";
import Group from "../src/models/group.model.js";
import Message from "../src/models/message.model.js";
import User from "../src/models/user.model.js";

const person = (fullName) => ({
  _id: new mongoose.Types.ObjectId(),
  fullName,
  email: `${fullName.toLowerCase()}@example.test`,
  password: "hashed-secret",
  profilePic: `/${fullName}.png`,
});
const [asha, rohan, outsider] = ["Asha", "Rohan", "Outsider"].map(person);
const group = { _id: new mongoose.Types.ObjectId(), name: "Trip", admin: asha._id, members: [asha._id, rohan._id] };
const message = { _id: new mongoose.Types.ObjectId(), groupId: group._id, senderId: asha._id, text: "Meet at six" };

// Stands in for the database driver, so real Mongoose queries, field selection and populate still run.
function fakeCollection(model, docs) {
  const find = ({ _id, groupId, members }, { projection } = {}) => {
    const ids = _id && [].concat(_id.$in ?? _id).map(String);
    const included = Object.keys(projection ?? {}).filter((field) => projection[field]);
    const excluded = Object.keys(projection ?? {}).filter((field) => !projection[field]);
    return docs
      .filter((doc) => !ids || ids.includes(String(doc._id)))
      .filter((doc) => !groupId || String(doc.groupId) === String(groupId))
      .filter((doc) => !members || doc.members.some((id) => String(id) === String(members)))
      .map((doc) => Object.fromEntries(Object.entries(doc).filter(([field]) =>
        field === "_id" || (included.length ? included.includes(field) : !excluded.includes(field)))));
  };
  mock.method(model.collection, "find", (filter, options) => ({ toArray: async () => find(filter, options) }));
  mock.method(model.collection, "findOne", async (filter, options) => find(filter, options)[0] ?? null);
  mock.method(model.collection, "insertOne", async (doc) => {
    docs.push(doc);
    return { acknowledged: true, insertedId: doc._id };
  });
}

async function run(controller, user, { params = {}, body = {} } = {}) {
  const res = {
    status(code) { this.code = code; return this; },
    json(data) { this.body = JSON.parse(JSON.stringify(data)); return this; },
  };
  await controller({ user, params, body }, res);
  return res;
}

const readMessages = (user, groupId) => run(getGroupMessages, user, { params: { groupId: String(groupId) } });
const publicProfile = ({ _id, fullName, profilePic }) => ({ _id: String(_id), fullName, profilePic });

beforeEach(() => {
  fakeCollection(User, [asha, rohan, outsider]);
  fakeCollection(Group, [group]);
  fakeCollection(Message, [message]);
});
afterEach(() => mock.restoreAll());

test("a group member can read its messages", async () => {
  const { code, body } = await readMessages(rohan, group._id);
  assert.equal(code, 200);
  assert.deepEqual(body.map(({ text }) => text), ["Meet at six"]);
  assert.deepEqual(body[0].senderId, publicProfile(asha));
});

test("someone outside the group gets 403 and the messages are never loaded", async () => {
  const { code, body } = await readMessages(outsider, group._id);
  assert.equal(code, 403);
  assert.deepEqual(body, { message: "You are not a member of this group" });
  assert.equal(Message.collection.find.mock.callCount(), 0);
});

test("a malformed group ID gets 400 and a missing group gets 404", async () => {
  assert.equal((await readMessages(asha, "not-an-id")).code, 400);
  assert.equal((await readMessages(asha, new mongoose.Types.ObjectId())).code, 404);
  assert.equal(Message.collection.find.mock.callCount(), 0);
});

test("listing groups returns only public profile fields", async () => {
  const { code, body } = await run(getUserGroups, rohan);
  assert.equal(code, 200);
  assert.equal(body.length, 1);
  assert.deepEqual(body[0].admin, publicProfile(asha));
  assert.deepEqual(body[0].members, [asha, rohan].map(publicProfile));
});

test("creating a group returns only public profile fields", async () => {
  const { code, body } = await run(createGroup, asha, { body: { name: "Lunch", members: [String(rohan._id)] } });
  assert.equal(code, 201);
  assert.deepEqual(body.admin, publicProfile(asha));
  assert.deepEqual(new Set(body.members.map(({ fullName }) => fullName)), new Set(["Asha", "Rohan"]));
  assert.doesNotMatch(JSON.stringify(body), /example\.test|hashed-secret/);
});
