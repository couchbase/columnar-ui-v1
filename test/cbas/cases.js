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
  env.controller.createNewCatalog();
  env.scope = env.modal.scope();
  env.digest();
  env.scope.options.catalog_name = "cat";
  env.scope.options.catalog_source = options.source || "REST";
  env.scope.options.catalog_link = options.link || "";
  env.digest();
  return env;
}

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
    equal(beer.freshness, '< 1s behind', 'beer');

    const link = {LinkName: 'Local'};
    const all = env.cwQueryService.getLinkFreshness(link);
    equal(all.worst, '1m 5s behind', 'worst over the link');
    equal(all.behind, 2, 'behind over the link');
    equal(all.known, 3, 'collections with a known lag');
    const s2 = env.cwQueryService.getLinkFreshness(link, {DataverseName: 's2'});
    equal(s2.worst, '< 1s behind', 'worst within one scope');
    equal(s2.behind, 1, 'behind within one scope');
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
      {progress: 0.927, scopes: [{name: 's1', collections: [{name: 'route'}]}]}]}]});
    equal(hotel.itemsRemaining, 1234567, 'a backfill shows its count');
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

    equal(JSON.stringify(env.poll()), '{}', 'the first poll fetches every collection');
    equal(JSON.stringify(env.poll()), '{"worst":5}', 'then only the furthest behind');

    hotel.expanded = true;
    const opened = env.poll();
    equal(JSON.stringify(opened), '{"database":"db1","scope":"s1","collection":"hotel","link":"Local"}',
          'an opened collection is asked for by name');
    equal(JSON.stringify(env.poll()), '{"worst":5}', 'taking turns with the furthest behind');

    beer.expanded = true;
    equal(JSON.stringify(env.poll()), '{"link":"Local"}', 'two opened collections share only their link');

    equal(JSON.stringify(env.poll(30000)), '{}', 'every collection again after 30 s');

    hotel.expanded = beer.expanded = false;
    env.cwQueryService.options.furthest_behind = 0;
    const sent = env.requests.length;
    env.poll();
    equal(env.requests.length, sent, 'with nothing on screen that needs it, nothing is asked for');
  }],

  ['a filtered poll speaks only for the collections it asked about', function () {
    let answer = ingestion({'s1.hotel': 7000, 's2.beer': 3000});
    const env = statusEnv(function () { return answer; });
    const hotel = collection('db1', 's1', 'hotel'), beer = collection('db1', 's2', 'beer');
    env.cwQueryService.shadows.push(hotel, beer);
    env.cwQueryService.options.furthest_behind = 0;
    env.poll();
    equal(hotel.freshness, '7s behind');
    equal(beer.freshness, '3s behind');

    // hotel's link stopped: the filtered status no longer lists it
    hotel.expanded = true;
    answer = {links: []};
    equal(JSON.stringify(env.poll()), '{"database":"db1","scope":"s1","collection":"hotel","link":"Local"}');
    equal(hotel.freshness, null, 'a collection the filter covers but the status leaves out is not ingesting');
    equal(hotel.remaining, env.cwQueryService.datasetDisconnectedState, 'and is shown as disconnected');
    equal(beer.freshness, '3s behind', 'one outside the filter keeps its lag');
    const link = env.cwQueryService.getLinkFreshness({LinkName: 'Local'});
    equal(link.known, 1, "the link's roll-up still counts the collection the poll did not ask about");
    equal(link.worst, '3s behind');
  }],

  ['the furthest-behind list comes from worst=N, furthest behind first', function () {
    const env = statusEnv(function (params) {
      return params.worst
        ? ingestion({'s1.hotel': 2000, 's1.route': 90000, 's2.beer': 0})
        : ingestion({'s1.hotel': 1000, 's1.route': 1000, 's2.beer': 1000, 's2.brewery': 4000});
    });
    const hotel = collection('db1', 's1', 'hotel'), route = collection('db1', 's1', 'route'),
          beer = collection('db1', 's2', 'beer'), brewery = collection('db1', 's2', 'brewery');
    env.cwQueryService.shadows.push(hotel, route, beer, brewery);
    env.cwQueryService.options.furthest_behind = 3;
    env.poll();
    equal(env.cwQueryService.furthestBehind.map(r => r.name).join(),
          'db1.s2.brewery,db1.s1.hotel,db1.s1.route', 'a full poll ranks every collection');

    equal(JSON.stringify(env.poll()), '{"worst":3}');
    equal(env.cwQueryService.furthestBehind.map(r => r.name + ' ' + r.freshness).join(),
          'db1.s1.route 1m 30s behind,db1.s1.hotel 2s behind', 'an up-to-date collection is not listed');
    equal(brewery.freshness, '4s behind', 'a collection worst=N leaves out keeps its last lag');
    equal(route.freshness, '1m 30s behind', 'one it lists is updated');

    env.cwQueryService.setFurthestBehind(0);
    equal(env.cwQueryService.furthestBehind, null, 'turning the list off clears it');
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

];
