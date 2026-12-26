import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import mongoose from "mongoose";
import { getUsersForSidebar, searchUsers } from "../src/controllers/message.controller.js";
import Message from "../src/models/message.model.js";
import User from "../src/models/user.model.js";

const me = new mongoose.Types.ObjectId();
const priya = { _id: new mongoose.Types.ObjectId(), fullName: "Priya Sharma (Work)", email: "priya@example.test" };

function fakeUsers(users) {
  const calls = {};
  mock.method(User, "find", (filter) => {
    calls.filter = filter;
    const query = {
      select(fields) { calls.fields = fields; return query; },
      sort() { return query; },
      limit() { return query; },
      then: (resolve) => resolve(users),
    };
    return query;
  });
  return calls;
}

async function run(controller, query = {}) {
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await controller({ user: { _id: me }, query }, res);
  return res;
}

const matches = ({ $or: [name, email] }, user) =>
  name.$and.every(({ fullName }) => fullName.test(user.fullName)) || email.email.test(user.email);

afterEach(() => mock.restoreAll());

test("people are found by any part of their name, in any order, with symbols and extra spaces", async () => {
  const calls = fakeUsers([priya]);
  for (const query of ["priya", "Sharma  priya", "Sharma (Work)", "(", " PRIYA "]) {
    assert.equal((await run(searchUsers, { query })).code, 200, query);
    assert.ok(matches(calls.filter, priya), query);
  }
  for (const query of ["rohan", "priya rohan", "+", ".*"]) {
    assert.equal((await run(searchUsers, { query })).code, 200, query);
    assert.equal(matches(calls.filter, priya), false, query);
  }
});

test("search excludes yourself, returns public fields only and does not reveal partial emails", async () => {
  const calls = fakeUsers([priya]);
  await run(searchUsers, { query: "example.test" });
  assert.equal(matches(calls.filter, priya), false);
  assert.deepEqual(calls.filter._id, { $ne: me });
  assert.equal(calls.fields, "fullName profilePic");
  await run(searchUsers, { query: "PRIYA@example.test" });
  assert.ok(matches(calls.filter, priya));
});

test("an empty or malformed search returns nothing", async () => {
  fakeUsers([priya]);
  for (const query of [undefined, "  ", ["a", "b"], { $ne: "" }]) {
    assert.deepEqual((await run(searchUsers, { query })).body, []);
  }
});

test("the sidebar lists chat partners newest first with public fields only", async () => {
  const rohan = { _id: new mongoose.Types.ObjectId(), fullName: "Rohan" };
  const calls = fakeUsers([priya, rohan]);
  mock.method(Message, "aggregate", async () => [{ _id: rohan._id }, { _id: priya._id }]);
  const { body } = await run(getUsersForSidebar);
  assert.deepEqual(body.map((user) => user.fullName), ["Rohan", priya.fullName]);
  assert.equal(calls.fields, "fullName profilePic");
});
