/*
Copyright 2026-Present Couchbase, Inc.

Use of this software is governed by the Business Source License included in
the file licenses/BSL-Couchbase.txt.  As of the Change Date specified in that
file, in accordance with the Business Source License, use of this software will
be governed by the Apache License, Version 2.0, included in the file
licenses/APL2.txt.
*/

// The External Functions tab of the Settings section, judged by what it sends
// to the service's config API and what it shows.
//
// The page is built the way the router builds it: from the state cbas_settings.js
// declares, its controller under the alias that state names and its template
// compiled against it. So a module that fails to load, or an alias the template
// does not read, fails here rather than rendering a blank tab. Only $http is
// stubbed, answered as the config endpoint would answer.

import angular from "angular";
import uiRouter from "@uirouter/angularjs";

import cwCbasSettings from "/_p/ui/cbas/cbas_settings.js";

import {makeHttp} from "./stubs.js";
import {ok, equal, contains, omits} from "./assert.js";
import {type} from "./dom.js";

const STATE = "app.admin.settings.externalFunctions";
const CONFIG_URL = "/_p/cbas/api/v1/config/service";

// The options this page shows, as the service answers them.
const CONFIG = {
  externalFunctionHttpEnabled: true,
  externalFunctionAllowedHosts: ["api.example.com", "*.example.org"],
  externalFunctionAllowPrivate: false,
  externalFunctionAllowLoopback: false,
  externalFunctionHttpTimeout: 30,
  externalFunctionHttpMaxTimeout: 120,
  externalFunctionHttpMaxRequestSize: 1048576,
  externalFunctionHttpMaxResponseSize: 33554432,
  externalFunctionHttpRateLimit: 10,
  externalFunctionHttpMaxRetries: 3,
  externalFunctionHttpRetryDelay: 250
};

// Options the service answers alongside them that the page leaves alone.
const NOT_SHOWN = {
  externalFunctionProxy: "http://squid.example.com:3128",
  externalFunctionProxyRequired: true
};

const DISABLED_WARNING = "External HTTP functions are switched off";

let counter = 0;

// `config` overrides what the service answers; `saveError` is the rejection
// its PUT answers with instead of accepting.
function makeSettingsEnv(options) {
  options = options || {};
  // `only` is the whole answer instead, as a service without these options gives it
  const stored = options.only ? Object.assign({}, options.only)
                              : Object.assign({}, CONFIG, NOT_SHOWN, options.config || {});
  const requests = [];
  const state = {handler: function () { return undefined; }};

  const moduleName = 'cbasSettingsTestEnv' + (counter += 1);
  angular.module(moduleName, [uiRouter])
    .config(['$provide', '$stateProvider', function ($provide, $stateProvider) {
      // angular.injector() does not bootstrap, so nothing has provided the
      // element UI-Router's $location wants.
      $provide.value('$rootElement', angular.element(document.createElement('div')));
      $provide.factory('$http', ['$q', function ($q) { return makeHttp($q, state); }]);
      // The admin console's states, which the tab hangs off. Without them it
      // is an orphan the registry never resolves.
      $stateProvider
        .state('app', {abstract: true})
        .state('app.admin', {abstract: true})
        .state('app.admin.settings', {abstract: true});
    }]);

  const injector = angular.injector(['ng', cwCbasSettings, moduleName]);
  const $rootScope = injector.get('$rootScope');
  const $q = injector.get('$q');

  state.handler = function (config) {
    requests.push(config);
    if (config.url === CONFIG_URL && config.method === 'GET') {
      return $q.resolve({data: angular.copy(stored)});
    }
    if (config.url === CONFIG_URL && config.method === 'PUT') {
      if (options.saveError) {
        return $q.reject(options.saveError);
      }
      Object.assign(stored, config.data);
      return $q.resolve({data: {restartRequired: false, pendingRestart: []}});
    }
    return $q.reject({status: 404, data: 'unexpected ' + config.method + ' ' + config.url});
  };

  const declaration = injector.get('$state').get(STATE);
  ok(declaration, STATE + ' is not registered');

  const scope = $rootScope.$new();
  const env = {
    injector: injector,
    requests: requests,
    digest: function () { $rootScope.$digest(); },
    // The last PUT's body: what the service would store.
    saved: function () {
      const puts = requests.filter(function (r) { return r.method === 'PUT' && r.url === CONFIG_URL; });
      ok(puts.length, 'nothing was saved');
      return puts[puts.length - 1].data;
    },
    // Attached, so a click on a submit button submits the form.
    render: function () {
      const element = angular.element('<div></div>');
      element.html(declaration.template);
      document.body.appendChild(element[0]);
      injector.get('$compile')(element)(scope);
      $rootScope.$digest();
      return element[0];
    }
  };

  // "cwSettingsController as functionsCtl": $controller publishes it on the
  // scope under whatever alias the state names, exactly as the router would.
  env.controller = injector.get('$controller')(declaration.controller, {$scope: scope});
  $rootScope.$digest();
  return env;
}

// The text of the info icon beside an option's label; null if it has none.
function helpOf(root, name) {
  const icon = root.querySelector('#' + name).closest('.formrow').querySelector('.icon-info[uib-tooltip]');
  return icon && icon.getAttribute('uib-tooltip').trim();
}

function buttonLabelled(root, label) {
  return Array.from(root.querySelectorAll('button'))
    .filter(b => b.textContent.trim() === label)[0] || null;
}

export default [

  ['the External Functions tab shows every option, with its current value', function () {
    const env = makeSettingsEnv();
    const root = env.render();
    Object.keys(CONFIG).forEach(function (name) {
      ok(root.querySelector('#' + name), name + ' is not on the page');
    });
    equal(root.querySelector('#externalFunctionAllowedHosts').value, "api.example.com\n*.example.org",
          'the allowed hosts, one per line');
    equal(root.querySelector('#externalFunctionHttpEnabled').checked, true);
    equal(root.querySelector('#externalFunctionHttpMaxRequestSize').value, "1048576");
    equal(root.querySelector('#externalFunctionHttpTimeout').value, "30");
    equal(buttonLabelled(root, "Save").disabled, true, 'nothing has changed to save');
  }],

  ['each option says what it does behind an info icon, and the proxy is not offered', function () {
    const env = makeSettingsEnv();
    const root = env.render();
    // this tab can be the first page opened, so nothing else has loaded it
    ok(env.injector.has('uibTooltipDirective'), 'the tab does not load the tooltips its icons need');
    Object.keys(CONFIG).forEach(function (name) {
      ok(helpOf(root, name), name + ' has no explanation');
    });
    contains(helpOf(root, 'externalFunctionHttpMaxTimeout'), "A function that sets a longer timeout gets this one");
    equal(root.querySelector('label[for=externalFunctionHttpTimeout]').textContent, "Default Timeout (seconds)",
          'used only when a function sets no timeout');
    contains(helpOf(root, 'externalFunctionHttpRateLimit'), "retries included");
    contains(helpOf(root, 'externalFunctionHttpRateLimit'), "not one per function or per link");
    contains(helpOf(root, 'externalFunctionAllowPrivate'), "169.254.169.254");
    contains(helpOf(root, 'externalFunctionAllowLoopback'), "127.0.0.1");
    contains(helpOf(root, 'externalFunctionHttpEnabled'), "queries already running are not stopped");
    contains(helpOf(root, 'externalFunctionHttpRateLimit'), "a second's worth at once");
    contains(helpOf(root, 'externalFunctionHttpRetryDelay'), "half as long again is added at random");
    omits(root.textContent, "retries included", 'shown on hover, not as lines under the fields');
    Object.keys(NOT_SHOWN).forEach(function (name) {
      equal(root.querySelector('#' + name), null, name + ' is set through the config API only');
    });
    omits(root.textContent.toLowerCase(), "proxy");
  }],

  ['external functions switched off are warned about until they are switched on and saved', function () {
    const env = makeSettingsEnv({config: {externalFunctionHttpEnabled: false}});
    const root = env.render();
    contains(root.textContent, DISABLED_WARNING);
    contains(root.textContent, "External HTTP functions are disabled", 'the error a query would get');

    env.controller.values.externalFunctionHttpEnabled = true;
    env.digest();
    contains(root.textContent, DISABLED_WARNING, 'ticked but unsaved, they are still off');

    env.controller.save();
    env.digest();
    equal(JSON.stringify(env.saved()), JSON.stringify({externalFunctionHttpEnabled: true}));
    omits(root.textContent, DISABLED_WARNING);
  }],

  ['a service older than 3.1 is not offered the form, nor said to have the functions switched off', function () {
    // until a rolling upgrade completes, even a 3.1 node runs the older release's service
    const env = makeSettingsEnv({only: {jvmArgs: null, storageBuffercacheSize: 268435456}});
    const root = env.render();
    contains(root.textContent, "not available until every node runs 3.1");
    omits(root.textContent, DISABLED_WARNING);
    equal(root.querySelectorAll('input').length, 0, 'no fields to fill in');
  }],

  ['external functions switched on are not warned about until they are switched off and saved', function () {
    const env = makeSettingsEnv();
    const root = env.render();
    omits(root.textContent, DISABLED_WARNING);

    env.controller.values.externalFunctionHttpEnabled = false;
    env.digest();
    omits(root.textContent, DISABLED_WARNING, 'unticked but unsaved, they are still on');

    env.controller.save();
    env.digest();
    contains(root.textContent, DISABLED_WARNING);
  }],

  ['the allowed hosts typed one per line go back as a list', function () {
    const env = makeSettingsEnv();
    const root = env.render();
    type(root.querySelector('#externalFunctionAllowedHosts'), "api.example.com\n *.example.org, 10.0.0.5\n\n");
    buttonLabelled(root, "Save").click();
    env.digest();
    equal(JSON.stringify(env.saved()),
          JSON.stringify({externalFunctionAllowedHosts: ["api.example.com", "*.example.org", "10.0.0.5"]}),
          'the service stores a list, and the text would be one host');
    equal(env.requests.filter(function (r) { return r.method === 'PUT'; })[0].mnHttp.isNotForm, true,
          'sent as JSON: a form keeps only the first host, and sends no [] at all');

    env.controller.values.externalFunctionAllowedHosts = "";
    env.controller.save();
    env.digest();
    equal(JSON.stringify(env.saved().externalFunctionAllowedHosts), "[]", 'an empty list, not [""]');
  }],

  ['only what was changed is sent, and never the proxy', function () {
    // A saved option is stored for good, pinning today's default; and the
    // proxy belongs to whoever set it through the config API.
    const env = makeSettingsEnv();
    const root = env.render();
    type(root.querySelector('#externalFunctionHttpTimeout'), "60");
    buttonLabelled(root, "Save").click();
    env.digest();
    equal(JSON.stringify(env.saved()), JSON.stringify({externalFunctionHttpTimeout: 60}));
  }],

  ['a size typed back unchanged is not a change', function () {
    // it loads as a number and the text box gives back a string; sent, it
    // would pin today's default
    const env = makeSettingsEnv();
    const root = env.render();
    const size = root.querySelector('#externalFunctionHttpMaxRequestSize');
    // ngModel ignores text equal to what it last took, so go elsewhere and back
    type(size, "2MiB");
    type(size, "1048576");
    equal(buttonLabelled(root, "Save").disabled, true, 'nothing has changed to save');
    equal(env.controller.hasChanges(), false);

    type(root.querySelector('#externalFunctionHttpTimeout'), "60");
    buttonLabelled(root, "Save").click();
    env.digest();
    equal(JSON.stringify(env.saved()), JSON.stringify({externalFunctionHttpTimeout: 60}), 'the size is not sent');
  }],

  ['loopback is allowed on its own, apart from the private addresses', function () {
    const env = makeSettingsEnv();
    const root = env.render();
    root.querySelector('#externalFunctionAllowLoopback').click();
    buttonLabelled(root, "Save").click();
    env.digest();
    equal(JSON.stringify(env.saved()), JSON.stringify({externalFunctionAllowLoopback: true}));
  }],

  ['a save applies at once: the page shows what was stored and asks for no restart', function () {
    // the service applies every one of these options live
    const env = makeSettingsEnv();
    const root = env.render();
    env.controller.values.externalFunctionHttpRateLimit = 0;
    env.controller.save();
    env.digest();
    // the tooltips fetch their template through $http too
    const config = env.requests.filter(function (r) { return r.url === CONFIG_URL; });
    equal(config.map(function (r) { return r.method; }).join(" "), "GET PUT GET", 'read again after the save');
    equal(config.length, env.requests.filter(function (r) { return r.method !== 'GET'; }).length + 2,
          'and nothing else sent, a restart included');
    equal(root.querySelector('#externalFunctionHttpRateLimit').value, "0");
    equal(buttonLabelled(root, "Save").disabled, true, 'what is shown is what is stored');
    omits(root.textContent.toLowerCase(), "restart");
  }],

  ['an option the service refuses is reported', function () {
    // as the service answers it
    const msg = "Invalid value for parameter 'externalFunctionHttpMaxRequestSize': 1lightyear";
    const env = makeSettingsEnv({saveError: {status: 400, data: {errors: [{code: 21008, msg: msg}],
                                                                 status: "errors"}}});
    const root = env.render();
    env.controller.values.externalFunctionHttpMaxRequestSize = "1lightyear";
    env.controller.save();
    env.digest();
    equal(env.controller.error, msg);
    contains(root.textContent, msg);
  }],

];
