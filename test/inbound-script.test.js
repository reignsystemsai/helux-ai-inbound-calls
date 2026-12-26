"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { assistanceLine, blocksSpeech, isDpaLink } = require("../program-policy");

test("the inbound script never asks callers to explain their reason again", () => {
  const serverSource = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );
  const forbiddenOwnWords = [
    ["in", "your", "own", "words"],
    ["in", "their", "own", "words"]
  ].map((words) => words.join("\\s+")).join("|");

  assert.doesNotMatch(serverSource, new RegExp(
    `(?:${forbiddenOwnWords})[\\s\\S]{0,100}(?:why|reason)[\\s\\S]{0,100}calling`,
    "i"
  ));
  assert.doesNotMatch(serverSource, new RegExp(
    `explain[\\s\\S]{0,60}(?:${forbiddenOwnWords})`,
    "i"
  ));
});

test("the inbound assistance script asks for purchase timeframe and leaves home prices to the secure site", () => {
  const serverSource = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  assert.match(
    serverSource,
    /Do not give a dollar example or ask for a home price\. Then ask:/
  );
  assert.equal(blocksSpeech("What is your purchase price?"), true);
  assert.match(
    serverSource,
    /How soon would you like to become a homeowner\?[\s\S]{0,160}Save the exact answer as homebuying_timeline/
  );
  assert.match(
    serverSource,
    /Never say[\s\S]{0,500}Let me think about what we need to do next/i
  );
});

test("the no-filler lock filters output without changing the script", () => {
  const serverSource = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  assert.doesNotMatch(serverSource, /DAISY_NO_FILLER_RESPONSE_RULE/);
  assert.match(
    serverSource,
    /const INLINE_UNSCRIPTED_FILLER[\s\S]{0,1800}code: "UNSCRIPTED_FILLER"/
  );
  assert.match(
    serverSource,
    /guardAssistantOutput\(assistantTranscriptBuffer\)[\s\S]{0,1600}activeResponseRequestOptions/
  );
  assert.match(
    serverSource,
    /Retry the same response using the existing script exactly/
  );
  assert.match(
    serverSource,
    /Then ask exactly:\s*"Before we continue, may I have your first and last name\?"/
  );
});

test("saved purchase location prevents a repeated city and state question", () => {
  const serverSource = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  assert.match(
    serverSource,
    /function inboundPurchaseLocationStateInstruction[\s\S]{0,1200}Location collection is complete/
  );
  assert.match(
    serverSource,
    /duplicatePurchaseLocationQuestion[\s\S]{0,800}DUPLICATE_PURCHASE_LOCATION_QUESTION/
  );
  assert.match(
    serverSource,
    /purchase city and state are already saved[\s\S]{0,200}Do not ask for either value again/i
  );
});

test("current assistance replies allow qualified state amounts and block repeated or unqualified amounts", () => {
  assert.equal(blocksSpeech(assistanceLine("FL")), false);
  assert.equal(blocksSpeech(assistanceLine("GA", "es")), false);
  assert.equal(blocksSpeech("Up to $35,000 in Florida and $35,000 for those who qualify."), true);
  assert.equal(blocksSpeech("Georgia offers up to $12,500."), true);
});

test("the application handoff uses the direct DPA page and requests SMS permission before sending", () => {
  const serverSource = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const applicationDefault = serverSource.match(/process\.env\.DPA_APPLICATION_URL \|\| "([^"]+)"/)?.[1];

  assert.equal(isDpaLink(applicationDefault), true);
  assert.equal(new URL(applicationDefault).pathname, "/application/");

  const sendStart = serverSource.indexOf('if (name === "send_resource_link") {');
  const sendBlock = serverSource.slice(sendStart, serverSource.indexOf('if (name === "create_specialist_handoff") {', sendStart));
  assert.ok(sendBlock.includes("safeArgs.consent_confirmed !== true"));
  assert.ok(sendBlock.indexOf("safeArgs.consent_confirmed") < sendBlock.indexOf("twilioClient.messages.create"));
  assert.ok(sendBlock.includes("programPolicy.isDpaLink(resource.url)"));
});

test("the approved readiness script stays intact while live policy blocks collecting financial details", () => {
  const serverSource = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  assert.match(
    serverSource,
    /HOW TO GET STARTED[\s\S]{0,1200}would you like to know what most programs are looking for\?/
  );
  assert.match(
    serverSource,
    /would you like to know what most programs are looking for\?[\s\S]{0,300}BASIC READINESS CONVERSATION/
  );
  assert.match(
    serverSource,
    /function buildDaisyInboundInstructions[\s\S]{0,1200}programPolicy.POLICY/
  );
});
