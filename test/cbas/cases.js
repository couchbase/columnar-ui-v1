/*
Copyright 2026-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

// What the catalog, Iceberg-collection and link dialogs do, judged by what the
// workbench would have sent: the DDL statement, or the link request. A dialog's
// job is to turn a handful of form fields into that, and every mistake that
// matters shows up there.

import angular from "angular";
import ngSanitize from "angular-sanitize";
import uiBootstrap from "angular-ui-bootstrap";
import {makeEnv} from "./env.js";
import {ok, equal, contains, omits} from "./assert.js";
import {type} from "./dom.js";

const REGIONS = ["us-east-1", "us-east-2", "eu-west-1"];

// Each cloud link type, the dialog object holding its fields, and the id of its
// Disable SSL Verify checkbox.
const CLOUD_LINKS = [["s3", "s3_link", "s3_disable_ssl_verify"],
                     ["azureblob", "azure_link", "azure_disable_ssl_verify"],
                     ["azuredatalake", "azure_link", "azure_disable_ssl_verify"],
                     ["gcs", "gcs_link", "gcs_disable_ssl_verify"]];

const AZURE_LINKS = ["azureblob", "azuredatalake"];

// Each Azure authentication method: what the server returns for a link that
// uses it, the dialog's value for it, and the label the dropdown shows.
const AZURE_AUTH_METHODS = [
  [{accountName: "acct", accountKey: "<redacted sensitive entry>"}, "sharedkey", "Shared Key"],
  [{sharedAccessSignature: "<redacted sensitive entry>"}, "sharedaccesssignature", "Shared Access Signature"],
  [{managedIdentity: true}, "managedidentity", "Managed Identity"],
  [{managedIdentity: true, clientId: "c"}, "managedidentity", "Managed Identity"],
  [{clientId: "c", tenantId: "t", clientSecret: "<redacted sensitive entry>"}, "clientsecret", "Client Secret"],
  [{}, "anonymous", "Anonymous (No credentials/authentication)"]];

// A new link dialog of `type`, opened and ready to fill in.
function linkDialog(type) {
  const env = makeEnv();
  env.controller.createNewLink();
  env.scope = env.modal.scope();
  env.scope.options.link_type = type;
  env.digest();
  return env;
}

const ENDPOINT = "https://api.example.com/v1";
const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
// What the server answers in place of an HTTP link's headers: one string for
// the lot, names included.
const REDACTED = "<redacted sensitive entry>";

// The request a link dialog's Save sends. Its PUT replaces the whole link, so
// anything missing from it is removed from the server.
function saveLink(env) {
  let sent = null;
  env.onHttp(function (config) {
    if (config.url.indexOf("/_p/cbas/api/v1/link/") === 0) {
      sent = config;
    }
    return undefined;
  });
  env.scope.submitLink();
  env.digest();
  ok(sent, 'no link request was sent');
  return sent;
}

// The request a link dialog's Test Connection sends, which the server answers
// with `answer`: a response body, or a rejection built with env.$q.reject.
function testLink(env, answer) {
  let sent = null;
  env.onHttp(function (config) {
    if (config.url.indexOf("/_p/cbas/api/v1/link/") === 0) {
      sent = config;
      return answer && answer.then ? answer : env.$q.resolve({data: answer || {status: "success", checks: []}});
    }
    return undefined;
  });
  env.scope.testLink();
  env.digest();
  ok(sent, 'no link request was sent');
  return sent;
}

// Presses a link dialog's Test Connection, which opens the test's own dialog:
// env.render() shows that one from here on. Returns the requests it sent, each
// answered by `answer(config)` or, without one, as a test that passed.
function openLinkTest(env, answer) {
  const sent = [];
  env.onHttp(function (config) {
    if (config.url.indexOf("/_p/cbas/api/v1/link/") === 0) {
      sent.push(config);
      return env.$q.resolve({data: (answer && answer(config)) || {status: "success", checks: []}});
    }
    return undefined;
  });
  env.scope.openLinkTest();
  env.digest();
  return sent;
}

// The edit dialog for an HTTP link that the server describes as `stored`.
function editHttpLink(stored) {
  const env = makeEnv();
  env.cwQueryService.links = [Object.assign({name: "api", scope: "Default", type: "http"}, stored)];
  env.controller.editLink({DVName: "Default", LinkName: "api"});
  env.scope = env.modal.scope();
  env.digest();
  return env;
}

// A catalog dialog, opened and ready to fill in. Vending is off by default,
// exactly as it ships.
function catalogDialog(options) {
  options = options || {};
  const env = makeEnv();
  // Only ever turned on: a test that asserts the option is hidden has to be
  // reading the value this UI ships with, not one the helper just wrote.
  if (options.vendingEnabled) {
    env.cwConstantsService.icebergVendingEnabled = true;
  }
  env.cwQueryService.awsRegions = REGIONS.slice();
  env.cwQueryService.links = options.links || [];
  env.cwQueryService.global_links = options.globalLinks || [];
  env.controller.createNewCatalog();
  env.scope = env.modal.scope();
  env.digest();
  env.scope.options.catalog_name = "cat";
  env.scope.options.catalog_source = options.source || "REST";
  env.scope.options.catalog_link = options.link || "";
  env.digest();
  return env;
}

// One global link of each type, as the metadata query reports them.
const GLOBAL_LINKS = [
  {LinkName: "s3Link", LinkType: "EXTERNAL", extLinkType: "S3"},
  {LinkName: "gcsLink", LinkType: "EXTERNAL", extLinkType: "GCS"},
  {LinkName: "httpLink", LinkType: "EXTERNAL", extLinkType: "HTTP"},
  {LinkName: "azureLink", LinkType: "EXTERNAL", extLinkType: "AZUREBLOB"},
  {LinkName: "kafkaLink", LinkType: "EXTERNAL", extLinkType: "KAFKA"},
  {LinkName: "remoteLink", LinkType: "INTERNAL", extLinkType: "COUCHBASE"}
];

// The link each catalog source may be reached through - what the server accepts.
const SOURCE_LINKS = {
  AWS_GLUE: "s3Link", AWS_GLUE_REST: "s3Link", S3_TABLES: "s3Link",
  BIGLAKE_METASTORE: "gcsLink",
  REST: "httpLink", NESSIE: "httpLink", NESSIE_REST: "httpLink"
};

// An Iceberg collection dialog on `catalog`, with `catalogs` in the metadata.
function icebergDialog(options) {
  options = options || {};
  const env = makeEnv();
  if (options.vendingEnabled) {
    env.cwConstantsService.icebergVendingEnabled = true;
  }
  env.cwQueryService.databases.push({DatabaseName: "db"});
  env.cwQueryService.dataverses.push({DatabaseName: "db", DataverseName: "scope"});
  (options.catalogs || [{CatalogName: "cat", VendedCredentials: true}])
    .forEach(catalog => env.cwQueryService.catalogs.push(catalog));
  env.controller.createNewIcebergCollection(env.cwQueryService.catalogs[0]);
  env.scope = env.modal.scope();
  env.digest();
  env.scope.options.collection_name = "coll";
  env.scope.options.selectedLink = "link1";
  env.scope.options.namespace = "ns";
  // Choosing a namespace reloads the table list and clears the chosen table,
  // so the table has to be picked after that has settled - as a user would.
  env.digest();
  env.scope.options.tableName = "tbl";
  return env;
}


// A workbench that may read the ingestion status, polled by hand on a clock the
// test moves, recording the query parameters of each status request it sends.
// The answer for each request comes from respond(params), or an empty status.
function statusEnv(respond) {
  const env = makeEnv();
  env.validateCbasService.canAccessStats = function () { return true; };
  // the workbench's default, whatever an earlier case left in local storage
  env.cwQueryService.options.furthest_behind = 5;
  env.now = 1000000;
  env.requests = [];
  env.onHttp(function (config) {
    if (config.url.indexOf("/status/ingestion") < 0) {
      return undefined;
    }
    env.requests.push(Object.assign({}, config.params));
    const answer = respond ? respond(config.params || {}) : {links: []};
    // failed(status, body) stands for an HTTP error
    return answer instanceof Failure ? env.$q.reject({status: answer.status, data: answer.data})
                                     : env.$q.resolve({data: answer});
  });
  env.poll = function (advance) {
    env.now += advance === undefined ? 5000 : advance;
    const realNow = Date.now;
    Date.now = function () { return env.now; };
    try {
      env.$rootScope.$broadcast("pollAnalyticsShadowingStats");
      env.digest();
    } finally {
      Date.now = realNow;
    }
    return env.requests.length ? env.requests[env.requests.length - 1] : null;
  };
  return env;
}

function Failure(status, data) { this.status = status; this.data = data; }
function failed(status, data) { return new Failure(status, data); }

// a collection as the workbench's keyspace query returns it: the name is in id, and
// collectionName is the source collection it ingests from, deliberately different here
function collection(db, dv, name, link) {
  return {DatabaseName: db, DataverseName: dv, id: name, collectionName: 'kv_' + name,
          bucketName: 'travel', scopeName: 'inventory',
          LinkName: link || 'Local', datasetFullyQualifiedName: dv + '.' + name, isDataset: true};
}

// one link, one state group per collection, with each collection's freshness lag
function ingestion(lags) {
  return {links: [{name: 'Local', status: 'healthy', state: Object.keys(lags).map(function (key) {
    const dot = key.lastIndexOf('.');
    const c = {name: key.slice(dot + 1)};
    if (lags[key] !== null) {
      c.freshnessLag = lags[key];
    }
    return {progress: 1.0, scopes: [{name: key.slice(0, dot), collections: [c]}]};
  })}]};
}

export default [

  // ----------------------------------------------------------------- catalog

  ['a catalog is created with the properties the dialog collected', function () {
    const env = catalogDialog();
    env.scope.options.catalog_params.uri = "https://iceberg.example";
    env.scope.options.catalog_params.sigv4SigningRegion = "us-east-2";
    env.scope.submitCatalog();
    env.digest();
    const sql = env.lastStatement();
    contains(sql, 'CREATE CATALOG `cat` TYPE Iceberg SOURCE REST');
    contains(sql, '"uri": "https://iceberg.example"');
    contains(sql, '"sigv4SigningRegion": "us-east-2"');
  }],

  ['the "Other" signing region is replaced by the one typed beside it', function () {
    const env = catalogDialog();
    env.scope.options.catalog_params.sigv4SigningRegion = "Other";
    env.scope.options.other_sigv4_region = "us-gov-west-1";
    env.scope.submitCatalog();
    env.digest();
    const sql = env.lastStatement();
    contains(sql, '"sigv4SigningRegion": "us-gov-west-1"');
    omits(sql, '"Other"', 'the escape-hatch marker must not reach the server');
  }],

  ['the signing region is preselected from the chosen link', function () {
    const env = catalogDialog({links: [{name: "l1", region: "us-east-2"}]});
    env.scope.options.catalog_link = "l1";
    env.digest();
    equal(env.scope.options.catalog_params.sigv4SigningRegion, "us-east-2");
    equal(env.scope.options.other_sigv4_region, "");
  }],

  ['a link region outside the list is kept through "Other"', function () {
    const env = catalogDialog({links: [{name: "l1", region: "us-iso-east-1"}]});
    env.scope.options.catalog_link = "l1";
    env.digest();
    equal(env.scope.options.catalog_params.sigv4SigningRegion, "Other");
    equal(env.scope.options.other_sigv4_region, "us-iso-east-1");
    env.scope.submitCatalog();
    env.digest();
    contains(env.lastStatement(), '"sigv4SigningRegion": "us-iso-east-1"');
  }],

  ['a link with no region leaves nothing behind from the last one', function () {
    const env = catalogDialog({links: [{name: "s3", region: "us-east-2"},
                                       {name: "nessie"}]});
    env.scope.options.catalog_link = "s3";
    env.digest();
    env.scope.options.catalog_link = "nessie";
    env.digest();
    equal(env.scope.options.catalog_params.sigv4SigningRegion, "");
    equal(env.scope.options.other_sigv4_region, "");
  }],

  ['the catalog vending option is hidden while the feature is off', function () {
    const env = catalogDialog({source: "REST"});
    equal(env.cwConstantsService.icebergVendingEnabled, false,
          'the flag ships off; a change here is a product decision, not a test fix');
    equal(env.scope.sourceCanVendCredentials(), false);
  }],

  ['the catalog vending option is offered only for a source that can vend', function () {
    const env = catalogDialog({vendingEnabled: true, source: "REST"});
    equal(env.scope.sourceCanVendCredentials(), true, 'REST');
    env.cwConstantsService.vendedCredentialsCatalogSources.forEach(function (source) {
      env.scope.options.catalog_source = source;
      env.digest();
      equal(env.scope.sourceCanVendCredentials(), true, source);
    });
    ["HIVE", "AWS_GLUE", "HADOOP"].forEach(function (source) {
      env.scope.options.catalog_source = source;
      env.digest();
      equal(env.scope.sourceCanVendCredentials(), false, source);
    });
  }],

  ['choosing a source that cannot vend turns vending off', function () {
    const env = catalogDialog({vendingEnabled: true, source: "REST"});
    env.scope.options.vendedCredentials = true;
    env.digest();
    env.scope.options.catalog_source = "HIVE";
    env.digest();
    equal(env.scope.options.vendedCredentials, false,
          'a hidden checkbox must not go on vending');
    env.scope.submitCatalog();
    env.digest();
    omits(env.lastStatement(), 'vendedCredentials');
  }],

  ['a vending catalog says so in its DDL, and a plain one says nothing', function () {
    const vending = catalogDialog({vendingEnabled: true, source: "REST"});
    vending.scope.options.vendedCredentials = true;
    vending.digest();
    vending.scope.submitCatalog();
    vending.digest();
    contains(vending.lastStatement(), '"vendedCredentials": "true"');

    const plain = catalogDialog({vendingEnabled: true, source: "REST"});
    plain.scope.submitCatalog();
    plain.digest();
    omits(plain.lastStatement(), 'vendedCredentials',
          'an absent property is what tells the server "not vending"');
  }],

  ['the signing name defaults to a value the select actually offers', function () {
    const env = catalogDialog({source: "S3_TABLES"});
    equal(env.scope.options.catalog_params.sigv4SigningName, "glue");
    env.scope.options.catalog_params.sigv4SigningName = "s3tables";
    env.scope.options.catalog_source = "AWS_GLUE_REST";
    env.digest();
    equal(env.scope.options.catalog_params.sigv4SigningName, "glue",
          'only S3_TABLES offers s3tables; carrying it over blanks the select');
  }],

  ['a catalog source is offered only the links of the type it needs', function () {
    const env = catalogDialog({globalLinks: GLOBAL_LINKS});
    Object.keys(SOURCE_LINKS).forEach(function (source) {
      env.scope.options.catalog_source = source;
      env.digest();
      equal(JSON.stringify(env.scope.getAvailableLinks()), JSON.stringify([SOURCE_LINKS[source]]), source);
    });
  }],

  ['every source the dialog offers knows which links it needs', function () {
    const env = catalogDialog({globalLinks: GLOBAL_LINKS});
    const offered = Array.from(env.render().querySelectorAll('#catalog_source option'))
      .map(option => option.value).filter(Boolean);
    ok(offered.length > 0, 'the dialog offers no sources');
    offered.forEach(function (source) {
      ok(SOURCE_LINKS[source], source + ' is offered but this test does not know its link');
      env.scope.options.catalog_source = source;
      env.digest();
      equal(JSON.stringify(env.scope.getAvailableLinks()), JSON.stringify([SOURCE_LINKS[source]]), source);
    });
  }],

  ['no link is offered until a source is chosen', function () {
    const env = catalogDialog({globalLinks: GLOBAL_LINKS});
    env.scope.options.catalog_source = "";
    env.digest();
    equal(env.scope.getAvailableLinks().length, 0);
    const select = env.render().querySelector('#catalog_link');
    ok(select.disabled, 'the link select stays disabled until there is a source');
  }],

  ['changing the source drops a link of the wrong type and keeps one that fits', function () {
    const env = catalogDialog({globalLinks: GLOBAL_LINKS, source: "AWS_GLUE"});
    env.scope.options.catalog_link = "s3Link";
    env.digest();
    env.scope.options.catalog_source = "S3_TABLES";
    env.digest();
    equal(env.scope.options.catalog_link, "s3Link", 'an S3 link still fits S3 Tables');
    env.scope.options.catalog_source = "NESSIE";
    env.digest();
    equal(env.scope.options.catalog_link, "", 'an S3 link must not be sent for Nessie');
  }],

  ['the link list in the dialog follows the source', function () {
    const env = catalogDialog({globalLinks: GLOBAL_LINKS, source: "BIGLAKE_METASTORE"});
    const shown = Array.from(env.render().querySelectorAll('#catalog_link option'))
      .map(option => option.value).filter(Boolean);
    equal(JSON.stringify(shown), JSON.stringify(["gcsLink"]));
  }],

  // ------------------------------------------------------- iceberg collection

  ['a collection is created AT the chosen link', function () {
    const env = icebergDialog();
    env.modal.ok();
    const sql = env.lastStatement();
    contains(sql, 'CREATE EXTERNAL COLLECTION `db`.`scope`.`coll`');
    contains(sql, 'ON `cat`');
    contains(sql, 'AT `link1`');
  }],

  ['a vending collection is created without a link', function () {
    const env = icebergDialog({vendingEnabled: true});
    env.scope.options.vendedCredentials = true;
    env.digest();
    env.modal.ok();
    const sql = env.lastStatement();
    contains(sql, 'ON `cat`');
    omits(sql, ' AT ', 'omitting AT is what tells the server to use the catalog credentials');
  }],

  ['the collection vending option is hidden while the feature is off', function () {
    const env = icebergDialog({catalogs: [{CatalogName: "cat", VendedCredentials: true}]});
    equal(env.cwConstantsService.icebergVendingEnabled, false,
          'the flag ships off; a change here is a product decision, not a test fix');
    equal(env.scope.catalogVendsCredentials(), false);
  }],

  ['the collection vending option is offered only for a catalog that vends', function () {
    const env = icebergDialog({
      vendingEnabled: true,
      catalogs: [{CatalogName: "vends", VendedCredentials: true},
                 {CatalogName: "plain", VendedCredentials: false}]
    });
    equal(env.scope.catalogVendsCredentials(), true, 'vends');
    env.scope.options.selectedCatalog = "plain";
    env.digest();
    equal(env.scope.catalogVendsCredentials(), false, 'plain');
  }],

  ['switching to a catalog that does not vend restores the link', function () {
    const env = icebergDialog({
      vendingEnabled: true,
      catalogs: [{CatalogName: "vends", VendedCredentials: true},
                 {CatalogName: "plain", VendedCredentials: false}]
    });
    env.scope.options.vendedCredentials = true;
    env.digest();
    env.scope.options.selectedCatalog = "plain";
    env.digest();
    equal(env.scope.options.vendedCredentials, false);
    env.modal.ok();
    contains(env.lastStatement(), 'AT `link1`',
             'without the link the server would reject the statement');
  }],

  // ------------------------------------------------------------ the markup

  ['the catalog dialog shows the vending checkbox exactly when it applies', function () {
    const off = catalogDialog({source: "REST"});
    equal(off.render().querySelector('#catalog_vended_credentials'), null,
          'the feature is off, so the checkbox must not be in the markup');

    const on = catalogDialog({vendingEnabled: true, source: "REST"});
    const checkbox = on.render().querySelector('#catalog_vended_credentials');
    ok(checkbox, 'a REST catalog offers vending');

    on.scope.options.catalog_source = "HIVE";
    on.digest();
    equal(on.render().querySelector('#catalog_vended_credentials'), null,
          'HIVE cannot vend');
  }],

  ['every source that may vend is one the dialog can select', function () {
    const env = catalogDialog({vendingEnabled: true});
    const offered = Array.from(env.render().querySelectorAll('#catalog_source option'))
      .map(option => option.value);
    env.cwConstantsService.vendedCredentialsCatalogSources.forEach(function (source) {
      ok(offered.indexOf(source) >= 0,
         source + ' can vend but is not one of the sources the dialog offers: ' +
         offered.filter(Boolean).join(', '));
    });
  }],

  ['ticking the box in the catalog dialog reaches the statement', function () {
    const env = catalogDialog({vendingEnabled: true, source: "REST"});
    const checkbox = env.render().querySelector('#catalog_vended_credentials');
    checkbox.click();
    env.digest();
    equal(env.scope.options.vendedCredentials, true, 'the checkbox drives the model');
    env.scope.submitCatalog();
    env.digest();
    contains(env.lastStatement(), '"vendedCredentials": "true"');
  }],

  ['the collection dialog shows the vending checkbox exactly when it applies', function () {
    const catalogs = [{CatalogName: "vends", VendedCredentials: true},
                      {CatalogName: "plain", VendedCredentials: false}];

    const off = icebergDialog({catalogs: catalogs});
    equal(off.render().querySelector('#iceberg_vended_credentials'), null,
          'the feature is off, so the checkbox must not be in the markup');

    const on = icebergDialog({vendingEnabled: true, catalogs: catalogs});
    ok(on.render().querySelector('#iceberg_vended_credentials'), 'a vending catalog');

    on.scope.options.selectedCatalog = "plain";
    on.digest();
    equal(on.render().querySelector('#iceberg_vended_credentials'), null,
          'a catalog that does not vend');
  }],

  ['the link stops being asked for once the collection vends', function () {
    const env = icebergDialog({vendingEnabled: true});
    const root = env.render();
    const link = root.querySelector('#iceberg_link');
    ok(link, 'the link select');
    equal(link.disabled, false);
    equal(link.required, true, 'a collection with no vending needs a link');

    root.querySelector('#iceberg_vended_credentials').click();
    env.digest();
    equal(link.disabled, true, 'the link is not used when the catalog vends');
    equal(link.required, false, 'and an empty one must not block the form');
  }],

  // ------------------------------------------------------ catalog metadata

  ['a catalog knows whether it vends, whatever the metadata says', function () {
    const env = makeEnv();
    const statements = [];
    env.onHttp(function (config) {
      const statement = config.data && config.data.statement;
      if (!statement) {
        return undefined;
      }
      statements.push(statement);
      return env.$q.resolve({data: {results: [
        {isCatalog: true, CatalogName: "on", VendedCredentials: "true"},
        {isCatalog: true, CatalogName: "off", VendedCredentials: "false"},
        // what every catalog created before the feature existed looks like
        {isCatalog: true, CatalogName: "absent"}
      ]}});
    });

    env.cwQueryService.updateBuckets();
    env.digest();

    const catalogs = {};
    env.cwQueryService.catalogs.forEach(c => { catalogs[c.CatalogName] = c.VendedCredentials; });
    equal(catalogs.on, true, '"true"');
    equal(catalogs.off, false, '"false"');
    equal(catalogs.absent, false, 'absent property');

    ok(statements.some(s => s.indexOf('AS VendedCredentials') >= 0),
       'the metadata query must project the property the dialogs read:\n' + statements.join('\n'));
  }],


  // ------------------------------------------------------------ link dialog

  ['every cloud link offers Disable SSL Verify, except over plain http', function () {
    for (const [type, link, id] of CLOUD_LINKS) {
      const env = linkDialog(type);
      env.scope.options[link].endpoint = "https://storage.example.com";
      env.digest();
      ok(env.render().querySelector('#' + id), type + ' over https');

      env.scope.options[link].endpoint = "http://storage.example.com";
      env.digest();
      equal(env.render().querySelector('#' + id), null, type + ' over http has no TLS to verify');
    }
  }],

  ['Disable SSL Verify reaches the server for every cloud link', function () {
    for (const [type, link] of CLOUD_LINKS) {
      for (const value of [true, false]) {
        const env = linkDialog(type);
        let sent;
        env.onHttp(function (config) { sent = config.data; return env.$q.resolve({data: {}}); });
        env.scope.options[link].disable_ssl_verify = value;
        env.scope.options.link_name = "l";
        env.cwQueryService.createLink(env.scope.options);
        env.digest();
        ok(sent, type + ': no request was sent');
        equal(sent.disableSslVerify, value, type + ' sends ' + value);
      }
    }
  }],

  ['Disable SSL Verify is read back when a link is edited', function () {
    for (const [type, link] of CLOUD_LINKS) {
      const env = linkDialog(type);
      env.cwQueryService.convertAPIdataToDialogScope({type: type, disableSslVerify: true}, env.scope.options);
      equal(env.scope.options[link].disable_ssl_verify, true, type + ' set');
      // the server omits the property when it is false
      env.cwQueryService.convertAPIdataToDialogScope({type: type}, env.scope.options);
      equal(env.scope.options[link].disable_ssl_verify, false, type + ' omitted');
    }
  }],

  ['Azure links offer every authentication method outside developer preview', function () {
    for (const type of AZURE_LINKS) {
      const env = linkDialog(type);
      ok(!env.scope.isDeveloperPreview(), 'the cluster is not in developer preview, as it ships');
      const offered = Array.from(env.render().querySelectorAll('#azure_auth_type option'))
        .map(option => option.value);
      for (const method of AZURE_AUTH_METHODS.map(method => method[1])) {
        ok(offered.indexOf(method) >= 0, type + ' offers ' + method + ', got ' + JSON.stringify(offered));
      }
    }
  }],

  ['editing an Azure link shows the authentication method it was created with', function () {
    for (const type of AZURE_LINKS) {
      for (const [stored, method, label] of AZURE_AUTH_METHODS) {
        const env = linkDialog(type);
        // start from another method, so a link that sets none has to reset it
        env.scope.options.azure_link.auth_type = method === "clientsecret" ? "sharedkey" : "clientsecret";
        env.cwQueryService.convertAPIdataToDialogScope(
          Object.assign({type: type, endpoint: "https://acct.blob.core.windows.net"}, stored),
          env.scope.options);
        env.digest();
        equal(env.scope.options.azure_link.auth_type, method, type + ' ' + JSON.stringify(stored));
        const select = env.render().querySelector('#azure_auth_type');
        equal(select.value, method, type + ': the dropdown is blank for ' + method);
        equal(select.selectedOptions[0].textContent.trim(), label, type + ' ' + method);
      }
    }
  }],

  ['an Azure managed identity link sends no secret, and a client secret link sends all three ids', function () {
    for (const type of AZURE_LINKS) {
      const sent = {};
      for (const [method, fields] of [["managedidentity", {client_id: ""}],
                                      ["managedidentity", {client_id: "c"}],
                                      ["clientsecret", {client_id: "c", tenant_id: "t", client_secret: "s"}]]) {
        const env = linkDialog(type);
        env.onHttp(function (config) { sent[method + fields.client_id] = config.data; return env.$q.resolve({data: {}}); });
        env.scope.options.link_name = "l";
        env.scope.options.azure_link.endpoint = "https://acct.blob.core.windows.net";
        env.scope.options.azure_link.auth_type = method;
        Object.assign(env.scope.options.azure_link, fields);
        env.cwQueryService.createLink(env.scope.options);
        env.digest();
      }
      const systemAssigned = sent["managedidentity"], userAssigned = sent["managedidentityc"];
      const secret = sent["clientsecretc"];
      ok(systemAssigned && userAssigned && secret, type + ': a request was not sent');
      equal(systemAssigned.managedIdentity, true, type);
      ok(!("clientId" in systemAssigned), type + ': a system-assigned identity sends no client id');
      equal(userAssigned.managedIdentity, true, type);
      equal(userAssigned.clientId, "c", type + ': a user-assigned identity names its client id');
      for (const body of [systemAssigned, userAssigned]) {
        ok(!("tenantId" in body) && !("clientSecret" in body), type + ': the server refuses these with managedIdentity');
      }
      equal(secret.clientId, "c", type);
      equal(secret.tenantId, "t", type);
      equal(secret.clientSecret, "s", type);
      ok(!("managedIdentity" in secret), type + ': a client secret link is not a managed identity one');
    }
  }],

  ['an HTTP link sends its endpoint, its headers as a JSON string, and its certificate', function () {
    const env = linkDialog("http");
    env.scope.options.link_name = "api";
    env.scope.options.http_link.endpoint = ENDPOINT;
    // a colon in the value is part of the value
    env.scope.options.http_link.headers = "X-Api-Key: abc\n\nX-Origin:  https://app.example.com ";
    env.scope.options.http_link.certificate = PEM;
    const sent = saveLink(env);
    equal(sent.method, "POST");
    equal(sent.data.endpoint, ENDPOINT);
    equal(sent.data.headers,
          JSON.stringify({"X-Api-Key": "abc", "X-Origin": "https://app.example.com"}),
          'a form sends an object as headers[name]=value, which the server drops');
    equal(sent.data.certificate, PEM);
  }],

  ['an HTTP link leaves out the fields left empty', function () {
    const env = linkDialog("http");
    env.scope.options.link_name = "api";
    env.scope.options.http_link.headers = "\n  \n";
    const sent = saveLink(env).data;
    ["endpoint", "headers", "certificate"].forEach(function (field) {
      ok(!(field in sent), field + ' was sent as ' + JSON.stringify(sent[field]));
    });
  }],

  ['editing an HTTP link keeps its endpoint and certificate, and flags its hidden headers', function () {
    const env = editHttpLink({endpoint: ENDPOINT, certificate: PEM, headers: REDACTED});
    const http = env.scope.options.http_link;
    equal(http.endpoint, ENDPOINT);
    equal(http.certificate, PEM);
    equal(http.headers, "", 'the redaction marker is not a header to offer back');
    equal(http.has_hidden_headers, true);

    const sent = saveLink(env);
    equal(sent.method, "PUT");
    equal(sent.data.endpoint, ENDPOINT, 'an edit that drops the endpoint removes it');
    equal(sent.data.certificate, PEM, 'and the same for the certificate');
    omits(JSON.stringify(sent.data), "redacted");

    equal(editHttpLink({endpoint: ENDPOINT}).scope.options.http_link.has_hidden_headers, false,
          'a link without headers');
  }],

  ['the hidden-headers note shows only for a link whose headers were hidden', function () {
    const hidden = editHttpLink({endpoint: ENDPOINT, certificate: PEM, headers: REDACTED}).render();
    ok(hidden.querySelector('#http_hidden_headers'), 'a link with headers');
    equal(hidden.querySelector('#http_endpoint').value, ENDPOINT, 'the endpoint is prefilled');
    equal(hidden.querySelector('#http_certificate').value, PEM, 'and the certificate');

    equal(editHttpLink({endpoint: ENDPOINT}).render().querySelector('#http_hidden_headers'), null,
          'a link without headers');
    equal(linkDialog("http").render().querySelector('#http_hidden_headers'), null, 'a new link');
  }],

  ['testing a link sends what Save would, marked as a test that saves nothing', function () {
    const env = linkDialog("http");
    env.scope.options.link_name = "api";
    env.scope.options.http_link.endpoint = ENDPOINT;
    const saved = saveLink(env);
    const tested = testLink(env);
    equal(tested.method, "POST");
    equal(tested.url, saved.url);
    equal(tested.data.validateOnly, true, 'without it the test creates the link');
    equal(JSON.stringify(Object.assign({}, tested.data, {validateOnly: undefined})), JSON.stringify(saved.data),
          'a test of anything but what Save sends says nothing about the saved link');

    const edit = editHttpLink({endpoint: ENDPOINT});
    equal(testLink(edit).method, "PUT", 'testing an edit as a new link fails on the name');
  }],

  ['a link test names a place to reach only for an object store, and only when one is given', function () {
    for (const [type] of CLOUD_LINKS) {
      const env = linkDialog(type);
      env.scope.options.link_name = "store";
      equal(env.render().querySelector('#link_test_target'), null, type + ' is aimed from the form being filled in');
      ok(env.render().querySelector('.panel-content #link_test_button'), type + ' has no Test Connection button');
      equal(env.render().querySelector('.panel-footer #link_test_button'), null,
            'a fourth button does not fit in the footer of an edit');
      const opened = openLinkTest(env);
      equal(opened.length, 1, type + ' is not tested as the dialog opens');
      const bare = opened[0].data;
      ["testTarget", "testPath", "testWrite", "testList"].forEach(function (field) {
        ok(!(field in bare), type + ' sent ' + field + ' with no target');
      });

      env.scope.linkTest.target = "data";
      env.scope.linkTest.path = "in/";
      env.scope.linkTest.write = true;
      env.digest();
      const aimed = testLink(env).data;
      equal(aimed.testTarget, "data", type);
      equal(aimed.testPath, "in/", type);
      equal(aimed.testWrite, true, type);
      ok(env.render().querySelector('#link_test_target'), type + ' offers no target field');
    }

    const kafka = linkDialog("kafka");
    kafka.scope.options.link_name = "stream";
    openLinkTest(kafka);
    // left over from another type's dialog; a Kafka link has nothing of the kind
    kafka.scope.linkTest.target = "data";
    kafka.digest();
    ok(!("testTarget" in testLink(kafka).data), 'a target was sent for a Kafka link');
    equal(kafka.render().querySelector('#link_test_target'), null, 'a Kafka link offers a target field');
  }],

  ['a remote link test can name a bucket and collection, and asks about write access without writing', function () {
    const env = linkDialog("couchbase");
    env.scope.options.link_name = "remote";
    // a user who may not list is answered without targets, and types the names
    openLinkTest(env);
    env.scope.linkTest.target = "travel";
    env.scope.linkTest.path = "inventory.hotel";
    env.scope.linkTest.write = true;
    env.digest();
    const aimed = testLink(env).data;
    equal(aimed.testTarget, "travel");
    equal(aimed.testPath, "inventory.hotel");
    equal(aimed.testWrite, true);
    const page = env.render();
    equal(page.querySelector('#link_test_path').placeholder, "scope.collection (optional)");
    contains(page.querySelector('label[for=link_test_write]').textContent, "nothing is written");
  }],

  ['a remote link test offers the buckets and collections its user can see', function () {
    const env = linkDialog("couchbase");
    env.scope.options.link_name = "remote";
    env.digest();
    const sent = openLinkTest(env, function (config) {
      if (!config.data.testList) {
        return null;
      }
      return {status: "success", checks: [{name: "authenticate", status: "ok", msg: "connected"}],
              targets: config.data.testTarget ? ["inventory.airline", "inventory.hotel"] : ["orders", "travel"]};
    });
    equal(sent.length, 1);
    equal(sent[0].data.testList, true, 'the buckets are not asked for as the dialog opens');
    ok(!("testTarget" in sent[0].data));
    let page = env.render();
    const buckets = Array.from(page.querySelectorAll('#link_test_target_list option')).map(o => o.textContent);
    equal(JSON.stringify(buckets), JSON.stringify(["None: test the remote cluster alone", "orders", "travel"]));
    equal(page.querySelector('#link_test_target'), null, 'a bucket is typed although there are some to choose from');
    contains(page.querySelector('#link_test_result').textContent, "Authenticate: connected",
             'listing authenticated, which is the test of the link alone');
    ok(page.querySelector('#link_test_path'), 'collections are offered before a bucket is chosen');

    env.scope.linkTest.path = "left.over";
    env.scope.linkTest.target = "travel";
    env.digest();
    equal(sent.length, 2, 'choosing a bucket does not ask for its collections');
    equal(sent[1].data.testList, true);
    equal(sent[1].data.testTarget, "travel");
    equal(env.scope.linkTest.path, null, 'a collection of another bucket is kept');
    page = env.render();
    const collections = Array.from(page.querySelectorAll('#link_test_path_list option')).map(o => o.textContent);
    equal(JSON.stringify(collections),
          JSON.stringify(["The whole bucket", "inventory.airline", "inventory.hotel"]));
    equal(env.scope.linkTest.result, null, 'the result for no bucket still stands');

    env.scope.linkTest.path = "inventory.hotel";
    env.digest();
    const aimed = testLink(env).data;
    ok(!("testList" in aimed), 'the test itself lists');
    equal(aimed.testTarget, "travel");
    equal(aimed.testPath, "inventory.hotel");
  }],

  ['a test of an edited link offers where its collections read from, and tests none of them unasked', function () {
    const env = linkDialog("s3");
    env.scope.options.link_name = "store";
    env.digest();
    const places = [{target: "data", path: "in/", collections: ["sales.raw", "sales.returns", "sales.eu"]},
                    {target: "archive", path: "", collections: ["old"]}];
    const sent = openLinkTest(env, function () {
      return {status: "success", checks: [], inUse: places};
    });
    equal(sent.length, 1);
    ok(!("testTarget" in sent[0].data), 'a place in use was tested as the dialog opened');
    ok(!("testInUse" in sent[0].data), 'every place in use was tested as the dialog opened');
    let page = env.render();
    const offered = Array.from(page.querySelectorAll('#link_test_in_use option')).map(o => o.textContent);
    equal(JSON.stringify(offered), JSON.stringify(["None: name what to test below",
      "sales.raw, sales.returns and 1 more: data/in/", "old: archive"]));

    env.scope.linkTest.from = env.scope.linkTest.inUse[0];
    env.digest();
    equal(env.scope.linkTest.target, "data", 'choosing a place does not aim the test at it');
    equal(env.scope.linkTest.path, "in/");
    const aimed = testLink(env, {status: "success", checks: []}).data;
    equal(aimed.testTarget, "data");
    equal(aimed.testPath, "in/");
    ok(env.render().querySelector('#link_test_in_use'), 'the places are withdrawn by a test that does not list them');

    env.scope.linkTest.from = null;
    env.digest();
    equal(env.scope.linkTest.target, null, 'choosing none leaves the place filled in');
    equal(env.scope.linkTest.path, null);

    env.scope.linkTest.from = env.scope.linkTest.inUse[0];
    env.digest();
    env.scope.linkTest.target = "elsewhere";
    env.digest();
    equal(env.scope.linkTest.from, null, 'a place typed over is still shown as taken from a collection');
    equal(env.scope.linkTest.target, "elsewhere", 'a place typed over is not kept');
    equal(env.scope.linkTest.path, "in/");
  }],

  ['a test of a new link offers no collections to take a place from', function () {
    const env = linkDialog("s3");
    env.scope.options.link_name = "store";
    env.digest();
    openLinkTest(env);
    equal(env.render().querySelector('#link_test_in_use'), null, 'a new link offers places in use');
  }],

  ['an HTTP link test can name a URL, and offers neither a path nor a write test', function () {
    const env = linkDialog("http");
    env.scope.options.link_name = "api";
    env.scope.options.http_link.endpoint = ENDPOINT;
    openLinkTest(env);
    env.scope.linkTest.target = "https://catalog.example.com/v1/config";
    // left over from another type's dialog
    env.scope.linkTest.path = "in/";
    env.scope.linkTest.write = true;
    env.digest();
    const aimed = testLink(env).data;
    equal(aimed.testTarget, "https://catalog.example.com/v1/config");
    ok(!("testPath" in aimed), 'a path was sent for an HTTP link');
    ok(!("testWrite" in aimed), 'a write test was asked of an HTTP link, which the server skips');
    const page = env.render();
    ok(page.querySelector('#link_test_target'), 'an HTTP link offers no URL to test');
    equal(page.querySelector('#link_test_path'), null, 'an HTTP link offers a path');
    equal(page.querySelector('#link_test_write'), null, 'an HTTP link offers a write test');
  }],

  ['a link test result shows each check, and is withdrawn when the form changes', function () {
    const env = linkDialog("s3");
    env.scope.options.link_name = "store";
    env.digest();
    openLinkTest(env);
    testLink(env, {status: "failure", checks: [
      {name: "authenticate", status: "ok", msg: "connected"},
      {name: "read", status: "failed", code: 24086, msg: "NoSuchBucket"}]});
    const shown = env.render().querySelector('#link_test_result');
    ok(shown, 'the result is not shown');
    contains(shown.textContent, "Connection test failed");
    contains(shown.textContent, "Read: NoSuchBucket");
    contains(shown.textContent, "Authenticate: connected");

    env.scope.options.s3_link.region = "eu-west-1";
    env.digest();
    equal(env.scope.linkTest.result, null, 'the result of the form as it was still stands');
    equal(env.render().querySelector('#link_test_result'), null);

    testLink(env, {status: "inconclusive", checks: []});
    contains(env.render().querySelector('#link_test_result').textContent, "inconclusive");
    env.scope.linkTest.target = "data";
    env.digest();
    equal(env.scope.linkTest.result, null, 'a result for another target still stands');
  }],

  ['a link test that could not run says why, and an answer to a withdrawn test is dropped', function () {
    const env = linkDialog("s3");
    env.scope.options.link_name = "store";
    env.digest();
    testLink(env, env.$q.reject({status: 503, data: {errors: [{msg: "too many link tests"}]}}));
    contains(env.scope.linkTest.error, "too many link tests");
    equal(env.scope.linkTest.running, false);

    const late = env.$q.defer();
    testLink(env, late.promise);
    equal(env.scope.linkTest.running, true);
    env.scope.options.s3_link.region = "eu-west-1";
    env.digest();
    equal(env.scope.linkTest.running, false, 'the button stays disabled for a test nobody is waiting on');
    late.resolve({data: {status: "success", checks: []}});
    env.digest();
    equal(env.scope.linkTest.result, null, 'a result for the form as it was is shown against the form as it is');
  }],

  ['a header line without a colon keeps the link from being saved', function () {
    const env = linkDialog("http");
    env.scope.options.link_name = "api";
    env.digest();
    const root = env.render();
    const headers = root.querySelector('#http_headers');
    const save = root.querySelector('button[type=submit]');
    const message = Array.from(root.querySelectorAll('.error-form'))
      .filter(el => el.textContent.indexOf('one header per line') >= 0)[0];
    ok(headers && save && message, 'the headers field, its message and Save');

    type(headers, "X-Api-Key: abc\n\nAccept: application/json");
    env.digest();
    equal(save.disabled, false, 'Name: value lines, with a blank one between');
    ok(message.classList.contains('ng-hide'), 'and no complaint');

    type(headers, "X-Api-Key: abc\nAccept application/json");
    env.digest();
    equal(save.disabled, true, 'a line with no colon');
    ok(!message.classList.contains('ng-hide'), 'says why');
  }],

  // ------------------------------------------------------- ingestion status

  ['each collection shows its own freshness lag, and each link the worst of them', function () {
    const env = makeEnv();
    const shadow = (dv, name, link) => ({DataverseName: dv, id: name, collectionName: 'kv_' + name,
                                         LinkName: link, datasetFullyQualifiedName: dv + '.' + name});
    const hotel = shadow('s1', 'hotel', 'Local'), airline = shadow('s1', 'airline', 'Local'),
          route = shadow('s1', 'route', 'Local'), beer = shadow('s2', 'beer', 'Local');
    env.cwQueryService.shadows.push(hotel, airline, route, beer);

    // one state group spanning collections with different lags, as /api/v1/status/ingestion
    // groups collections by everything but their lag
    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [
      {progress: 1.0, scopes: [{name: 's1', collections: [
        {name: 'hotel', freshnessLag: 0}, {name: 'airline', freshnessLag: 65000}, {name: 'route'}]}]},
      {progress: 1.0, scopes: [{name: 's2', collections: [{name: 'beer', freshnessLag: 400}]}]}]}]});

    equal(hotel.freshness, 'up to date', 'hotel');
    equal(airline.freshness, '1m 5s behind', 'airline');
    equal(route.freshness, null, 'a lag the server does not know yet is not shown');
    equal(beer.freshness, '< 1s behind', 'under a second is behind, though by less than one');

    const link = {LinkName: 'Local'};
    const all = env.cwQueryService.getLinkFreshness(link);
    equal(all.worst, '1m 5s behind', 'worst over the link');
    equal(all.behind, 2, 'behind over the link, a sub-second lag among them');
    equal(all.known, 3, 'collections with a known lag');
    equal(all.text, 'worst 1m 5s behind | 2 of 3 collections behind', 'on one line');
    const s2 = env.cwQueryService.getLinkFreshness(link, {DataverseName: 's2'});
    equal(s2.worst, '< 1s behind', 'worst within one scope, under a second');
    equal(s2.behind, 1, 'behind within one scope');
    hotel.freshnessLag = 0;
    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [
      {progress: 1.0, scopes: [{name: 's1', collections: [{name: 'hotel', freshnessLag: 0}]}]}]}]});
    equal(env.cwQueryService.getLinkFreshness(link).text, 'collections up to date', 'with none behind');
  }],

  ['a collection missing from the ingestion status loses its freshness lag', function () {
    const env = makeEnv();
    const hotel = {DataverseName: 's1', id: 'hotel', collectionName: 'kv_hotel', LinkName: 'Local',
                   datasetFullyQualifiedName: 's1.hotel'};
    env.cwQueryService.shadows.push(hotel);
    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [
      {progress: 1.0, scopes: [{name: 's1', collections: [{name: 'hotel', freshnessLag: 7000}]}]}]}]});
    equal(hotel.freshness, '7s behind');

    // a disconnected link drops out of the status, and its stale lag must not linger
    env.cwQueryService.applyShadowingStats({links: []});
    equal(hotel.freshness, null);
    equal(env.cwQueryService.getLinkFreshness({LinkName: 'Local'}), null);
  }],

  ['a collection shows how many items remain only when the server counted them', function () {
    const env = makeEnv();
    const shadow = (name) => ({DataverseName: 's1', id: name, collectionName: 'kv_' + name,
                               LinkName: 'Local', datasetFullyQualifiedName: 's1.' + name});
    const hotel = shadow('hotel'), route = shadow('route');
    env.cwQueryService.shadows.push(hotel, route);

    // itemsRemaining is reported only while a collection backfills from seqno 0
    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [
      {progress: 0.25, itemsRemaining: 1234567, timeLag: 65000,
       scopes: [{name: 's1', collections: [{name: 'hotel'}]}]},
      {progress: 0.927, timeLag: 400, scopes: [{name: 's1', collections: [{name: 'route'}]}]}]}]});
    equal(hotel.itemsRemaining, 1234567, 'a backfill shows its count');
    equal(hotel.timeLag, '1m 5s');
    equal(route.timeLag, '< 1s', 'under a second is shown as such, not as nothing');
    equal(route.itemsRemaining, null, 'a catch-up has no count, so none is shown');
    equal(route.remaining, 1, 'though it is still not caught up');

    // a disconnected link drops out of the status, and its stale count must not linger
    env.cwQueryService.applyShadowingStats({links: []});
    equal(hotel.itemsRemaining, null);
  }],

  ['each poll asks only for what the workbench shows', function () {
    const env = statusEnv();
    const hotel = collection('db1', 's1', 'hotel'), beer = collection('db2', 's2', 'beer');
    env.cwQueryService.shadows.push(hotel, beer);

    equal(JSON.stringify(env.poll()), '{"sparse":"true"}',
          'the first poll fetches every collection, in the sparse form (MB-76048)');
    let sent = env.requests.length;
    env.poll();
    equal(env.requests.length, sent, 'the furthest-behind list waits for the next full answer');

    hotel.expanded = true;
    const opened = env.poll();
    equal(JSON.stringify(opened), '{"database":"db1","scope":"s1","collection":"hotel","link":"Local"}',
          'an opened collection is asked for by name');
    ok(env.requests.every(params => !('worst' in params)), 'and worst=N never is');
    equal(opened.sparse, undefined, 'nor is the sparse form, which only the full answer needs');

    beer.expanded = true;
    equal(JSON.stringify(env.poll()), '{"link":"Local"}', 'two opened collections share only their link');

    equal(JSON.stringify(env.poll(30000)), '{"sparse":"true"}', 'every collection again after 30 s');

    hotel.expanded = beer.expanded = false;
    sent = env.requests.length;
    env.poll();
    equal(env.requests.length, sent, 'with nothing on screen that needs it, nothing is asked for');
  }],

  ['a filtered poll moves only the rates of the collections it asked about', function () {
    let answer = ingestion({'s1.hotel': 7000, 's2.beer': 3000});
    const env = statusEnv(function () { return answer; });
    const hotel = collection('db1', 's1', 'hotel'), beer = collection('db1', 's2', 'beer');
    env.cwQueryService.shadows.push(hotel, beer);
    env.poll();
    equal(hotel.freshness, '7s behind');
    equal(beer.freshness, '3s behind');

    // both taking updates, though only hotel is opened, so only hotel is asked about
    hotel.expanded = true;
    answer = {links: [{name: 'Local', state: [{progress: 0.5, mutationsPerSecond: 78000, scopes: [
      {name: 's1', collections: [{name: 'hotel', freshnessLag: 12000}]},
      {name: 's2', collections: [{name: 'beer', freshnessLag: 15000}]}]}]}]};
    equal(JSON.stringify(env.poll()), '{"database":"db1","scope":"s1","collection":"hotel","link":"Local"}');
    env.poll();
    equal(hotel.flowing, true, 'an opened collection starts pulsing between full answers');
    equal(hotel.statusText, '7s behind | 78K items/sec', 'and shows its rate');
    equal(beer.flowing, undefined, 'one outside the filter is left alone');
    equal(hotel.freshness, '7s behind', 'its lag is still the full answer\'s');
    equal(hotel.remaining, 0, 'and so is its progress');

    // hotel's link stopped: the filtered status no longer lists it
    answer = {links: []};
    env.poll();
    equal(hotel.flowing, false, 'a collection the filter covers but the status leaves out stops at once');
    equal(hotel.statusText, '7s behind', 'and drops its rate');
    equal(hotel.freshness, '7s behind', 'though it keeps the full answer\'s lag');
    equal(hotel.remaining, 0, 'and the next full answer says whether it is disconnected');
    const link = env.cwQueryService.getLinkFreshness({LinkName: 'Local'});
    equal(link.known, 2, "the link's roll-up is the full answer's");
    equal(link.worst, '7s behind');
  }],

  ['a collection a sparse answer leaves out is caught up, unless its link stands for none', function () {
    const caughtUp = (count) => ({progress: 1.0, mutationsPerSecond: 0, seqnoLag: 0, freshnessLag: 0, count: count});
    let answer = {default: caughtUp(2), links: [{name: 'Local', status: 'healthy', default: caughtUp(2), state: [
      {progress: 1.0, scopes: [{name: 's1', collections: [{name: 'route', freshnessLag: 7000}]}]},
      // a collection whose link is not ingesting from its bucket is always listed (MB-75895)
      {status: 'stopped', scopes: [{name: 's2', collections: [{name: 'beer'}]}]}]}]};
    const env = statusEnv(function () { return answer; });
    const hotel = collection('db1', 's1', 'hotel'), airline = collection('db1', 's1', 'airline'),
          route = collection('db1', 's1', 'route'), beer = collection('db1', 's2', 'beer'),
          far = collection('db1', 's3', 'far', 'Remote');
    env.cwQueryService.shadows.push(hotel, airline, route, beer, far);
    const disconnected = env.cwQueryService.datasetDisconnectedState;
    env.poll();

    equal(hotel.freshness, 'up to date', 'left out under a default: caught up');
    equal(hotel.remaining, 0, 'and not disconnected');
    equal(hotel.statusKnown, true, 'and known');
    equal(airline.freshness, 'up to date', 'as is every other collection the default stands for');
    equal(route.freshness, '7s behind', 'a listed collection keeps its own lag');
    equal(beer.remaining, disconnected, 'a listed collection that is not ingesting is disconnected');
    equal(beer.freshness, null, 'and shows no lag');
    equal(far.remaining, disconnected, 'one whose link the answer does not mention is not caught up');
    const link = env.cwQueryService.getLinkFreshness({LinkName: 'Local'});
    equal(JSON.stringify([link.worst, link.behind, link.known]), JSON.stringify(['7s behind', 1, 3]),
          "the link's roll-up counts the collections its default stands for");
    equal(env.cwQueryService.furthestBehind.map(r => r.name).join(), 'db1.s1.route', 'and only the listed one is behind');

    // a link whose default stands for no collection says nothing about one it leaves out
    answer = {default: caughtUp(0), links: [{name: 'Local', status: 'healthy', default: caughtUp(0), state: []}]};
    env.poll(30000);
    equal(hotel.remaining, disconnected, 'a count of 0 stands for nothing');
    equal(hotel.freshness, null);

    // a server without the sparse form ignores the parameter and lists every collection
    answer = ingestion({'s1.hotel': 0, 's1.route': 3000});
    env.poll(30000);
    equal(hotel.freshness, 'up to date', 'a dense answer is read as before');
    equal(route.freshness, '3s behind');
    equal(airline.remaining, disconnected, 'and one it leaves out is still not taken as caught up');
  }],

  ['the furthest-behind list ranks the last full answer, furthest behind first', function () {
    const env = statusEnv(function (params) {
      return !params.sparse
        ? ingestion({'s1.hotel': 2000, 's1.route': 90000, 's2.beer': 999})
        : ingestion({'s1.hotel': 1000, 's1.route': 3000, 's2.beer': 500, 's2.brewery': 4000});
    });
    const hotel = collection('db1', 's1', 'hotel'), route = collection('db1', 's1', 'route'),
          beer = collection('db1', 's2', 'beer'), brewery = collection('db1', 's2', 'brewery');
    env.cwQueryService.shadows.push(hotel, route, beer, brewery);
    env.cwQueryService.options.furthest_behind = 3;
    env.poll();
    equal(env.cwQueryService.furthestBehind.map(r => r.name + ' ' + r.freshness).join(),
          'db1.s2.brewery 4s behind,db1.s1.route 3s behind,db1.s1.hotel 1s behind', 'a full poll ranks every collection');

    hotel.expanded = true;
    env.poll();
    equal(env.cwQueryService.furthestBehind.map(r => r.name).join(),
          'db1.s2.brewery,db1.s1.route,db1.s1.hotel', 'a filtered answer does not re-rank it');

    const sent = env.requests.length;
    env.cwQueryService.setFurthestBehind(5);
    equal(env.requests.length, sent, 'a longer list asks the server nothing');
    equal(env.cwQueryService.furthestBehind.map(r => r.name + ' ' + r.freshness).join(),
          'db1.s2.brewery 4s behind,db1.s1.route 3s behind,db1.s1.hotel 1s behind,db1.s2.beer < 1s behind',
          'but is ranked from the same answer at once, a sub-second lag last');

    env.cwQueryService.setFurthestBehind(0);
    equal(env.cwQueryService.furthestBehind, null, 'turning the list off clears it');
  }],

  ['the furthest-behind list does not say nothing is behind when no lag was reported', function () {
    // a service older than 3.1 reports no freshness at all
    let lags = {'s1.hotel': null, 's2.beer': null};
    const env = statusEnv(function () { return ingestion(lags); });
    env.cwQueryService.shadows.push(collection('db1', 's1', 'hotel'), collection('db1', 's2', 'beer'));
    env.poll();
    equal(env.cwQueryService.furthestBehind.length, 0);
    equal(env.cwQueryService.freshnessKnown, false, 'no lag reported is not the same as none behind');

    lags = {'s1.hotel': 0, 's2.beer': null};
    env.poll(30000);
    equal(env.cwQueryService.furthestBehind.length, 0);
    equal(env.cwQueryService.freshnessKnown, true, 'one known lag of 0 is an answer');
  }],

  ['the furthest-behind list, the links and the status lines always show the same answer', function () {
    let answer;
    const env = statusEnv(function () { return answer; });
    const hotel = collection('db1', 's1', 'hotel'), route = collection('db1', 's1', 'route'),
          beer = collection('db1', 's2', 'beer');
    env.cwQueryService.shadows.push(hotel, route, beer);
    const qqs = env.cwQueryService;
    const status = qqs.ingestionStatus;
    // every lag on screen, as each panel shows it
    const screen = function () {
      const link = qqs.getLinkFreshness({LinkName: 'Local'});
      return JSON.stringify({
        furthest: (qqs.furthestBehind || []).map(r => r.name + ' ' + r.freshness),
        lines: [hotel, route, beer].map(c => c.id + ' ' + c.freshness + ' ' + c.remaining),
        link: link && [link.worst, link.behind, link.known],
        scopes: ['s1', 's2'].map(dv => { const f = qqs.getLinkFreshness({LinkName: 'Local'}, {DataverseName: dv});
                                         return f && [f.worst, f.behind]; })});
    };
    const agrees = function (what) {
      // a collection listed as behind shows that same lag on its own line, and the link's worst is the top of the list
      qqs.furthestBehind.forEach(function (row) {
        const shadow = [hotel, route, beer].filter(c => row.name === 'db1.' + c.DataverseName + '.' + c.id)[0];
        equal(shadow.freshness, row.freshness, what + ': ' + row.name + ' on its line');
      });
      const link = qqs.getLinkFreshness({LinkName: 'Local'});
      equal(link.worst, qqs.furthestBehind.length ? qqs.furthestBehind[0].freshness : 'up to date',
            what + ': the link\'s worst heads the list');
      equal(link.behind, qqs.furthestBehind.length, what + ': as many behind as listed');
    };

    answer = Object.assign(ingestion({'s1.hotel': 5000, 's1.route': 0, 's2.beer': 2000}), {asOf: 1700000000000});
    env.poll();
    agrees('first full answer');
    const shown = screen();

    // every answer between full ones disagrees with it, the opened collections' included
    hotel.expanded = beer.expanded = true;
    [ingestion({'s1.hotel': 0, 's1.route': 0, 's2.beer': 0}),
     ingestion({'s1.hotel': 60000, 's1.route': 9000, 's2.beer': 30000}),
     Object.assign(ingestion({'s1.hotel': 0}), {stale: true, asOf: 1}),
     {links: []}].forEach(function (between, i) {
      answer = between;
      const sent = env.poll();
      ok(Object.keys(sent).length > 0 && !sent.sparse, 'filtered poll ' + i);
      equal(screen(), shown, 'filtered poll ' + i + ' leaves every panel on the full answer');
      equal(status.asOf, 1700000000000, 'filtered poll ' + i + ' leaves it dated by the full answer');
      equal(status.stale, false, 'filtered poll ' + i + ' does not make it stale');
    });

    answer = ingestion({'s1.hotel': 0, 's1.route': 7000, 's2.beer': 400});
    equal(JSON.stringify(env.poll(30000)), '{"sparse":"true"}');
    agrees('next full answer');
    equal(screen(), JSON.stringify({
      furthest: ['db1.s1.route 7s behind', 'db1.s2.beer < 1s behind'],
      lines: ['hotel up to date 0', 'route 7s behind 0', 'beer < 1s behind 0'],
      link: ['7s behind', 2, 3],
      scopes: [['7s behind', 1], ['< 1s behind', 1]]}), 'which replaces every panel together');
  }],

  ['a failing ingestion status says so after three polls in a row, and clears on success', function () {
    let answer = ingestion({'s1.hotel': 7000});
    const env = statusEnv(function () { return answer; });
    const hotel = collection('db1', 's1', 'hotel');
    env.cwQueryService.shadows.push(hotel);
    const status = env.cwQueryService.ingestionStatus;
    env.poll();
    equal(status.stale, false, 'a fresh answer is not stale');
    const asOf = status.asOf;
    ok(asOf > 0, 'and is dated');

    answer = failed(503, {errors: [{code: 23108, msg: 'The ingestion status is unavailable: no answer'}],
                          status: 'errors'});
    env.poll(30000);
    env.poll(30000);
    equal(status.error, null, 'two failures are not yet worth a message');
    equal(status.stale, true, 'but what is shown is already out of date');
    equal(status.asOf, asOf, 'and keeps the time it was current');
    equal(hotel.freshness, '7s behind', 'the last figures stay on screen');
    env.poll(30000);
    equal(status.error, 'Ingestion status unavailable (HTTP 503): The ingestion status is unavailable: no answer, retrying',
          'the third says what failed');

    answer = failed(500);
    env.poll(30000);
    equal(status.error, 'Ingestion status unavailable (HTTP 500), retrying', 'an empty error body');
    answer = failed(-1);
    env.poll(30000);
    equal(status.error, 'Ingestion status unavailable (no response), retrying', 'a request that timed out');

    answer = ingestion({'s1.hotel': 1000});
    env.poll(30000);
    equal(status.error, null, 'the first success clears the message');
    equal(status.stale, false, 'and the staleness');
    equal(status.failures, 0);
  }],

  ['a stale answer from the server is shown as of when it was current', function () {
    let answer = Object.assign(ingestion({'s1.hotel': 2000}), {stale: true, asOf: 1700000000000});
    const env = statusEnv(function () { return answer; });
    env.cwQueryService.shadows.push(collection('db1', 's1', 'hotel'));
    const status = env.cwQueryService.ingestionStatus;
    env.poll();
    equal(status.stale, true, 'stale on the response');
    equal(status.asOf, 1700000000000, 'dated by the server');
    equal(status.error, null, 'a stale answer is not a failure');

    answer = ingestion({'s1.hotel': 2000});
    answer.links[0].stale = true;
    answer.links[0].asOf = '2023-11-14T22:13:20Z';
    env.poll(30000);
    equal(status.stale, true, 'stale on a link');
    equal(status.asOf, 1700000000000, 'dated by that link');
  }],

  ['a 403 says the user may not see ingestion status, and stops polling', function () {
    const env = statusEnv(function () { return failed(403); });
    const status = env.cwQueryService.ingestionStatus;
    env.poll();
    equal(status.forbidden, true);
    equal(status.error, 'No permission to view ingestion status', 'at once, not after three tries');
    const sent = env.requests.length;
    env.poll();
    env.poll(30000);
    equal(env.requests.length, sent, 'no more requests');
    env.poll(30000);
    equal(env.requests.length, sent + 1, 'until a minute has passed, in case privileges change');
  }],

  ['no links at all is a state of its own, not a failure', function () {
    let answer = {links: []};
    const env = statusEnv(function () { return answer; });
    const status = env.cwQueryService.ingestionStatus;
    env.poll();
    equal(status.empty, true, 'what a user who may see no link gets');
    equal(status.error, null);
    answer = {};
    env.poll(30000);
    equal(status.empty, true, 'and what an older server sends for an empty instance');

    // a filtered answer that matches nothing says nothing about the rest
    answer = ingestion({'s1.hotel': 0});
    env.poll(30000);
    equal(status.empty, false);
    const hotel = collection('db1', 's1', 'hotel');
    env.cwQueryService.shadows.push(hotel);
    hotel.expanded = true;
    answer = {links: []};
    env.cwQueryService.options.furthest_behind = 0;
    env.poll();
    equal(status.empty, false, 'a filtered answer with no links');
  }],

  ['a collection listed without figures is disconnected, even on a connected link', function () {
    const env = statusEnv(function () {
      // MB-75895: a collection whose bucket the link is not ingesting from is listed with only a status
      return {links: [{name: 'Local', status: 'stopped', buckets: [{name: 'b1', state: 'running'},
                                                                  {name: 'b2', state: 'stopped'}],
        state: [{progress: 1.0, scopes: [{database: 'db1', name: 's1',
                                          collections: [{name: 'hotel', freshnessLag: 0}]}]},
                {status: 'stopped', scopes: [{database: 'db1', name: 's1', collections: [{name: 'beer'}]}]}]}]};
    });
    const hotel = collection('db1', 's1', 'hotel'), beer = collection('db1', 's1', 'beer');
    env.cwQueryService.shadows.push(hotel, beer);
    env.cwQueryService.global_links.push({LinkName: 'Local', IsActive: true});
    env.poll();
    equal(hotel.freshness, 'up to date', 'the collection that is ingesting');
    equal(beer.remaining, env.cwQueryService.datasetDisconnectedState,
          'the one that is not, although its link is connected');
    equal(beer.freshness, null);
    equal(env.cwQueryService.getLinkFreshness({LinkName: 'Local'}).known, 1,
          "and it does not count in the link's roll-up");
  }],

  ['the same scope in two databases is kept apart', function () {
    const env = statusEnv(function () {
      return {links: [{name: 'Local', status: 'healthy', state: [{progress: 1.0, scopes: [
        {database: 'db1', name: 's1', collections: [{name: 'hotel', freshnessLag: 2000}]},
        {database: 'db2', name: 's1', collections: [{name: 'hotel', freshnessLag: 9000}]}]}]}]};
    });
    const one = collection('db1', 's1', 'hotel'), two = collection('db2', 's1', 'hotel');
    env.cwQueryService.shadows.push(one, two);
    env.poll();
    equal(one.freshness, '2s behind', 'db1');
    equal(two.freshness, '9s behind', 'db2');
    equal(env.cwQueryService.furthestBehind.map(r => r.name).join(), 'db2.s1.hotel,db1.s1.hotel',
          'and each is listed under its own database');
  }],

  // ------------------------------------------------- the database tree

  ['hiding empty scopes hides a database left with none, until it gets a collection', function () {
    const env = makeEnv();
    const qc = env.controller, qqs = env.cwQueryService;
    qqs.databases.push({DatabaseName: 'travel'}, {DatabaseName: 'sales'}, {DatabaseName: 'bare'});
    qqs.dataverses.push({DatabaseName: 'travel', DataverseName: 'inventory'},
                        {DatabaseName: 'travel', DataverseName: 'tenant'},
                        {DatabaseName: 'sales', DataverseName: 'inventory'});
    qqs.shadows.push(collection('travel', 'inventory', 'hotel'));
    const sales = qqs.databases.filter(d => d.DatabaseName === 'sales')[0];
    const salesInventory = qqs.dataverses.filter(d => d.DatabaseName === 'sales')[0];

    equal(qc.scopeEmpty(salesInventory), true, 'a scope named like a full one in another database is still empty');
    equal(qc.databaseEmpty(qqs.databases.filter(d => d.DatabaseName === 'travel')[0]), false,
          'a database with one full scope is not empty, though another of its scopes is');
    equal(qc.databaseEmpty(sales), true, 'one whose scopes are all empty is');
    equal(qc.databaseEmpty(qqs.databases.filter(d => d.DatabaseName === 'bare')[0]), true, 'and so is one with no scope');

    qqs.shadows.push(collection('sales', 'inventory', 'orders'));
    equal(qc.databaseEmpty(sales), false, 'a collection created in it brings it back, with no reload');
  }],

  ['the tree hides empty databases with the toggle, and spaces databases as it spaces scopes', function () {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/_p/ui/cbas/cbas.html', false);
    xhr.send();
    const page = new DOMParser().parseFromString(xhr.responseText, 'text/html');
    const databases = Array.from(page.querySelectorAll('section[ng-repeat="database in qc.databases"]'));
    equal(databases.length, 1, 'one list of databases');
    const db = databases[0];
    equal(db && db.getAttribute('ng-if'), '!qc.databaseEmpty(database) || qc.showEmptyScopes()',
          'an empty database follows the empty-scopes toggle');
    ok(db && !/margin-bottom/.test(db.className), 'a database adds no margin of its own below its last scope');
    const toggle = Array.from(page.querySelectorAll('a[ng-click="qc.toggleEmptyScopes()"]'))[0];
    equal(toggle && toggle.textContent.replace(/\s+/g, ' ').trim(),
          'Show empty databases/scopes Hide empty databases/scopes', 'the toggle names both');

    const css = new CSSStyleSheet();
    css.replaceSync(Array.from(page.querySelectorAll('style')).map(el => el.textContent).join('\n'));
    const rule = sel => Array.from(css.cssRules).filter(r => r.selectorText === sel)[0];
    const between = rule('.cbas-database + .cbas-database');
    equal(between && between.style.marginTop, '1rem', 'with the header box, 1.5rem between databases, as between scopes');
    const last = rule('.cbas-database > section:last-child');
    ok(last && last.style.marginBottom === '0px' && last.style.getPropertyPriority('margin-bottom') === 'important',
       'and the last scope of an open one adds nothing on top');
  }],

  // ------------------------------------------------- collections taking updates

  ['a collection pulses after two polls with updates, and settles after two without', function () {
    const env = makeEnv();
    const hotel = collection('db1', 's1', 'hotel'), route = collection('db1', 's1', 'route');
    env.cwQueryService.shadows.push(hotel, route);
    // one state entry listing both, as other ingestion strategies and older servers group them
    const poll = (rate) => env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [
      Object.assign({progress: 1.0, scopes: [{name: 's1', collections: [{name: 'hotel'}, {name: 'route'}]}]},
                    rate === undefined ? {} : {mutationsPerSecond: rate})]}]});

    poll(206);
    equal(hotel.flowing, false, 'one poll with updates is not yet enough');
    equal(hotel.flowRate, '206 items/sec', 'though the rate is known at once');
    equal(hotel.flowStatus, 'idle', 'and the row calls it idle until it pulses');
    poll(53000);
    equal(hotel.flowing, true, 'two in a row are');
    equal(route.flowing, true, 'and every collection in the entry takes its rate');
    equal(hotel.flowStatus, '53K items/sec');
    poll(0);
    equal(hotel.flowing, true, 'one quiet poll does not stop it');
    poll(1500);
    equal(hotel.flowRate, '1.5K items/sec');
    poll(0);
    equal(hotel.flowing, true, 'a quiet poll between busy ones never counts as two');
    poll(undefined);
    equal(hotel.flowing, true, 'a server that reports no rate changes nothing');
    poll(0);
    equal(hotel.flowing, false, 'two quiet polls in a row do');
    equal(hotel.flowStatus, 'idle');
    poll(2500000);
    equal(hotel.flowRate, '2.5M items/sec');

  }],

  ['the pulse gives way to the warning, and stops while the figures are stale or failing', function () {
    const env = makeEnv();
    const qc = env.controller;
    const hotel = collection('db1', 's1', 'hotel');
    env.cwQueryService.shadows.push(hotel);
    const busy = {links: [{name: 'Local', state: [{progress: 1.0, mutationsPerSecond: 900,
      scopes: [{name: 's1', collections: [{name: 'hotel'}]}]}]}]};
    env.cwQueryService.applyShadowingStats(busy);
    env.cwQueryService.applyShadowingStats(busy);
    equal(qc.isIngesting(hotel), true, 'taking updates');

    const status = env.cwQueryService.ingestionStatus;
    status.stale = true;
    equal(qc.isIngesting(hotel), false, 'stale figures do not pulse');
    status.stale = false;
    status.error = 'Ingestion status unavailable (HTTP 503), retrying';
    equal(qc.isIngesting(hotel), false, 'nor do failing ones');
    status.error = null;

    hotel.remaining = env.cwQueryService.datasetDisconnectedState;
    equal(qc.isIngesting(hotel), false, 'a collection that is not ingesting shows only its warning');
    hotel.remaining = 0;

    // its link stopped: the status no longer lists it
    env.cwQueryService.applyShadowingStats({links: []});
    equal(hotel.flowing, false, 'a collection that dropped out stops at once');
    equal(hotel.statusText, 'not ingesting', 'and says so, with no rate');
    env.cwQueryService.applyShadowingStats(busy);
    equal(qc.isIngesting(hotel), false, 'and starts again only after two polls with updates');
  }],

  ['the status of a collection follows its name, and says nothing when up to date and idle', function () {
    const env = makeEnv();
    const qc = env.controller;
    const hotel = collection('db1', 's1', 'hotel'), route = collection('db1', 's1', 'route');
    env.cwQueryService.shadows.push(hotel, route);
    const line = (shadow) => shadow.statusText || '';
    const poll = (rate) => env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [
      Object.assign({progress: 1.0, scopes: [{name: 's1', collections: [{name: 'hotel', freshnessLag: 0}]}]},
                    rate === undefined ? {} : {mutationsPerSecond: rate}),
      {progress: 1.0, scopes: [{name: 's1', collections: [{name: 'route'}]}]}]}]});

    equal(line(hotel), '', 'nothing before the first poll');
    poll(206);
    equal(line(hotel), '', 'up to date and still idle: only the name, though updates have begun');
    equal(qc.isIngesting(hotel), false);
    poll(55000);
    equal(line(hotel), 'up to date | 55K items/sec', 'the rate once the icon pulses');
    equal(qc.isIngesting(hotel), true);
    poll(0);
    equal(line(hotel), 'up to date | 0 items/sec', 'a figure, not idle, while the icon still pulses');
    equal(qc.isIngesting(hotel), true);
    poll(0);
    equal(line(hotel), '', 'only the name again with the icon still');
    equal(qc.isIngesting(hotel), false);
    equal(line(route), '', 'a collection with no lag or rate known says nothing');

    // up to date means no gap at all; a sub-second one is still a gap
    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [{progress: 1.0, mutationsPerSecond: 0,
      scopes: [{name: 's1', collections: [{name: 'hotel', freshnessLag: 400}]}]}]}]});
    equal(line(hotel), '< 1s behind | idle', 'a sub-second lag, then the rate');

    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [{progress: 1.0, mutationsPerSecond: 0,
      scopes: [{name: 's1', collections: [{name: 'hotel'}]}]}]}]});
    equal(line(hotel), 'idle', 'with nothing before it, no separator');

    env.cwQueryService.applyShadowingStats({links: [{name: 'Local', state: [{progress: 0.25, itemsRemaining: 1234567,
      timeLag: 65000, mutationsPerSecond: 0, scopes: [{name: 's1', collections: [{name: 'hotel', freshnessLag: 0}]}]}]}]});
    equal(line(hotel), 'progress 25% | 1.2M items remaining | 1m 5s est. time remaining | up to date | idle',
          'a backfill says how it is going, even with no lag');

    env.cwQueryService.applyShadowingStats({links: []});
    equal(line(hotel), 'not ingesting', 'a collection that is not ingesting says so, with no rate');
  }],

  ['a collection no full answer has listed is muted as unknown, unless its link is down', function () {
    let answer = ingestion({'s1.hotel': 0});
    const env = statusEnv(function () { return answer; });
    const qc = env.controller, qqs = env.cwQueryService;
    const hotel = collection('db1', 's1', 'hotel'), fresh = collection('db1', 's1', 'fresh'),
          down = collection('db1', 's1', 'down', 'Remote');
    qqs.shadows.push(hotel, fresh, down);
    qqs.global_links.push({LinkName: 'Local', IsActive: true}, {LinkName: 'Remote', IsActive: false});
    equal(qc.isStatusUnknown(hotel), true, 'before the first answer, nothing is known');
    env.poll();
    equal(qc.isStatusUnknown(hotel), false, 'a collection the answer lists is known');
    equal(qc.isStatusUnknown(fresh), true, 'one it leaves out on a connected link, newly created say, is not');
    equal(qc.isStatusUnknown(down), false, 'one on a link that is down shows its warning instead');
    equal(down.remaining, qqs.datasetDisconnectedState);

    answer = ingestion({'s1.hotel': 0, 's1.fresh': 2000});
    env.poll(30000);
    equal(qc.isStatusUnknown(fresh), false, 'the next full answer that lists it makes it known');
    equal(fresh.freshness, '2s behind');

    const later = collection('db1', 's1', 'later');
    qqs.shadows.push(later);
    hotel.expanded = true;
    env.poll();
    equal(qc.isStatusUnknown(later), true, 'a filtered answer between full ones does not make one known');

    env.validateCbasService.canAccessStats = function () { return false; };
    equal(qc.isStatusUnknown(later), false, 'with no ingestion status to see, nothing is waiting on one');
  }],

  ['every collection icon in the tree pulses through one class, held still for reduced motion', function () {
    const env = makeEnv();
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/_p/ui/cbas/cbas.html', false);
    xhr.send();
    equal(xhr.status, 200, 'the workbench template');
    const page = new DOMParser().parseFromString(xhr.responseText, 'text/html');

    // the collection rows: a collection icon beside the collection's name
    const rows = Array.from(page.querySelectorAll('div.disclosure'))
      .filter(el => el.querySelector('span.icon.fa-database') && el.textContent.indexOf('{{shadow.id}}') >= 0);
    equal(rows.length, 3, 'one per view of the tree');
    // the workbench's own tooltip defaults, as the console loads them (app_config.js), so a tooltip
    // left on a row would be live here
    const consoleTooltips = 'cbasConsoleTooltips';
    angular.module(consoleTooltips, [uiBootstrap]).config(['$uibTooltipProvider', function (p) {
      p.options({placement: 'auto right', trigger: 'outsideClick'});
    }])
      // cbas.js registers the real one with the workbench module; no count is shown here
      .filter('humanNumber', function () { return function (n) { return n; }; });
    const uib = angular.injector(['ng', ngSanitize, consoleTooltips]);
    const $root = uib.get('$rootScope'), $compile = uib.get('$compile');
    env.validateCbasService.canAccessStats = function () { return true; };
    const compileRow = function (html) {
      const scope = $root.$new();
      scope.qc = env.controller;
      scope.shadow = {id: 'hotel', LinkName: 'Local', remaining: 0, flowing: true, statusKnown: true,
                      statusText: '7s behind | 55K items/sec'};
      const holder = angular.element('<div></div>');
      holder.html(html);
      document.body.appendChild(holder[0]);
      $compile(holder)(scope);
      scope.$digest();
      return {scope: scope, holder: holder, div: holder[0].querySelector('div.disclosure')};
    };
    rows.forEach(function (row, i) {
      const view = 'view ' + i;
      // the status is on the row itself, so the row has no tooltip of any kind
      ['uib-tooltip-html', 'uib-tooltip', 'tooltip-trigger', 'title'].forEach(function (a) {
        equal(row.getAttribute(a), null, view + ' has no ' + a);
      });
      const r = compileRow(row.outerHTML);
      ok(r.div.classList.contains('ellipsis'), view + ' stays on one line, cut short');
      const unknownIcon = r.div.querySelector('span.fa-database');
      ok(!unknownIcon.classList.contains('ingest-unknown'), view + ' shows a known status at full strength');
      r.scope.shadow.statusKnown = false;
      r.scope.$digest();
      ok(unknownIcon.classList.contains('ingest-unknown'), view + ' mutes the icon while the status is unknown');
      r.scope.shadow.statusKnown = true;
      r.scope.$digest();
      const status = r.div.querySelector('em.cbas-collection-status');
      ok(status, view + ' shows the status on the name\'s line');
      equal(status && status.textContent.trim(), '7s behind | 55K items/sec', view + ' as the service built it');
      r.scope.shadow.statusText = null;
      r.scope.$digest();
      ok(status && status.classList.contains('ng-hide'), view + ' shows only the name with no status');
      r.scope.shadow.statusText = '7s behind | 55K items/sec';
      r.scope.$digest();

      const icon = r.div.querySelector('span.fa-database');
      ok(icon.classList.contains('ingest-flowing'), view + ' pulses while taking updates');
      icon.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
      $root.$digest();
      equal(document.body.querySelector('.tooltip'), null, view + ' opens nothing on hover');
      r.div.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}));
      $root.$digest();

      r.scope.shadow.flowing = false;
      r.scope.$digest();
      ok(!icon.classList.contains('ingest-flowing'), view + ' is still when idle');
      r.holder.remove();
    });

    // the status is on the row, so the separate status line and its dead rate and seqno spans are gone
    ok(xhr.responseText.indexOf('shadow.mutationsPerSecond') < 0, 'no second, dead rate');
    ok(xhr.responseText.indexOf('shadow.seqnoLag') < 0, 'nor a seqno lag nothing sets');
    equal(page.querySelectorAll('em.cbas-collection-status').length, 3, 'a status on each collection row, only');

    // a roll-up is one line too, cut short, with the whole of it in its tooltip
    const rollups = Array.from(page.querySelectorAll('div[ng-show^="qc.getLinkFreshness("]'));
    equal(rollups.length, 2, 'one roll-up per link, and one per link in each scope');
    rollups.forEach(function (rollup, i) {
      ok(rollup.classList.contains('ellipsis'), 'roll-up ' + i + ' stays on one line');
      ok(rollup.getAttribute('uib-tooltip-html').indexOf('.text') >= 0, 'roll-up ' + i + ' gives its text in full');
      const scope = $root.$new();
      const summary = {text: 'worst 7s behind | 1 of 3 collections behind'};  // one object, as the service keeps
      scope.qc = {getLinkFreshness: () => summary,
                  ingestionStatusStyle: () => ({})};
      const holder = angular.element('<div></div>');
      holder.html(rollup.outerHTML);
      document.body.appendChild(holder[0]);
      $compile(holder)(scope);
      scope.$digest();
      equal(holder[0].innerText.trim(), 'worst 7s behind | 1 of 3 collections behind', 'roll-up ' + i + ' shows its text');
      holder.remove();
    });

    const css = new CSSStyleSheet();
    css.replaceSync(Array.from(page.querySelectorAll('style')).map(el => el.textContent).join('\n'));
    const rules = Array.from(css.cssRules);
    const pulse = rules.filter(r => r.selectorText === '.icon.ingest-flowing')[0];
    ok(pulse && pulse.style.animationName === 'cw-ingest-pulse', 'the pulse is a CSS animation');
    const still = rules.filter(r => r.media && r.media.mediaText.indexOf('prefers-reduced-motion') >= 0)
      .map(r => Array.from(r.cssRules).filter(x => x.selectorText === '.icon.ingest-flowing')[0])[0];
    ok(still && still.style.animationName === 'none', 'reduced motion holds the icon still');
    ok(still && still.style.color, 'and marks it some other way');
    const unknown = rules.filter(r => r.selectorText === '.icon.ingest-unknown')[0];
    equal(unknown && unknown.style.opacity, '0.5', 'an unknown status is muted as stale figures are');

    // opened, a linked collection names its link before its source collection and filter
    const sources = Array.from(page.querySelectorAll('p[title="link, source collection and filter"]'));
    equal(sources.length, 3, 'one source line per view of the tree');
    sources.forEach(function (source, i) {
      const scope = $root.$new();
      scope.shadow = {LinkName: 'ordersLink', bucketName: 'orders', scopeName: 'sales', collectionName: 'eu',
                      filter: 'region = "eu"'};
      const holder = angular.element('<div></div>');
      holder.html(source.outerHTML);
      document.body.appendChild(holder[0]);
      $compile(holder)(scope);
      scope.$digest();
      equal(holder[0].innerText.replace(/\s+/g, ' ').trim(), 'ordersLink \u2192 orders.sales.eu | region = "eu"',
            'view ' + i + ' gives link, source and filter');
      scope.shadow = {bucketName: 'orders', scopeName: 'sales', collectionName: 'eu'};
      scope.$digest();
      equal(holder[0].innerText.replace(/\s+/g, ' ').trim(), 'orders.sales.eu', 'view ' + i + ' with no link, no arrow');
      holder.remove();
    });
  }],

];
