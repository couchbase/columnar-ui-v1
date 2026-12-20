#!/usr/bin/env python3
"""Tests for test_cbas_dialogs.py: each case here breaks cbas-ui on purpose.

A test that cannot fail is worse than no test, because it reads as coverage.
Every entry below removes or corrupts one decision the dialogs make, copies the
UI tree with that damage in place, and asserts that some case in
test/cbas/cases.js notices. A mutation that no longer applies is a failure
too - otherwise it quietly stops testing anything the day the code it patches
is reworded.

    python3 test/test_cbas_mutations.py

Same requirements as test_cbas_dialogs.py: playwright and the sibling cbas-ui
checkout. One browser serves the whole run.
"""

import argparse
import os
import shutil
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import junit_xml
import test_cbas_dialogs

# (name, file, text to find, what to replace it with). The name says what the
# product would then do wrong, not which line moved.
MUTATIONS = [
    ('testing a link saves it',
     'cw_query_service.js',
     """    data.validateOnly = true;
""",
     ''),

    ('a link test result outlives an edit to the form it described',
     'cw_cbas_controller.js',
     """    linkDialogScope.$watch('options', retireLinkTest, true);""",
     ''),

    ('a link test of an edit is sent as a new link',
     'cw_query_service.js',
     """      method: linkDialogScope.is_new ? "POST" : "PUT",""",
     """      method: "POST","""),

    ('a vending catalog no longer says so in its DDL',
     'cw_query_service.js',
     """    if (options.vendedCredentials) {
      withOptions.push('"vendedCredentials": "true"');
    }""",
     ''),

    ('a vending collection is still created AT a link',
     'cw_cbas_controller.js',
     """(opts.vendedCredentials ? `` : ` AT \\`${opts.selectedLink}\\``) +""",
     """` AT \\`${opts.selectedLink}\\`` +"""),

    ('the vending property is read raw from the metadata, not as a string',
     'cw_query_service.js',
     """VendedCredentials: String(record.VendedCredentials).toLowerCase() === "true\"""",
     """VendedCredentials: record.VendedCredentials"""),

    ('the metadata query stops asking for the vending property',
     'cw_constants_service.js',
     """  )[0] AS VendedCredentials, ""","""  )[0] AS NotVendedCredentials, """),

    ('the "Other" signing region reaches the server literally',
     'cw_query_service.js',
     """      if (key === "sigv4SigningRegion" && value === "Other") {
        value = options.other_sigv4_region;
      }""",
     ''),

    ('a source that cannot vend keeps the vending flag it was left with',
     'cw_cbas_controller.js',
     """        if (!createNewCatalogDialogScope.sourceCanVendCredentials()) {
          createNewCatalogDialogScope.options.vendedCredentials = false;
        }""",
     ''),

    ('a catalog that does not vend keeps the vending flag it was left with',
     'cw_cbas_controller.js',
     """          if (!dialogScope.catalogVendsCredentials()) {
            dialogScope.options.vendedCredentials = false;
          }""",
     ''),

    ('the signing region is no longer preselected from the link',
     'cw_cbas_controller.js',
     """        if (createNewCatalogDialogScope.getAwsRegions().indexOf(info.region) >= 0) {""",
     """        if (false) {"""),

    ('the signing name is left pointing at an option the select lost',
     'cw_cbas_controller.js',
     """        createNewCatalogDialogScope.options.catalog_params.sigv4SigningName = "glue";""",
     ''),

    ('a catalog is offered every link, whatever its source',
     'cw_cbas_controller.js',
     """          .filter(link => (link.extLinkType || "").toUpperCase() === linkType)""",
     ''),

    ('a link chosen for the previous source survives a change of source',
     'cw_cbas_controller.js',
     """          createNewCatalogDialogScope.options.catalog_link = "";""",
     ''),

    ('a source is mapped to the wrong link type',
     'cw_constants_service.js',
     """    NESSIE: "HTTP",""",
     """    NESSIE: "S3","""),

    ('the dialog lists links without asking the source first',
     'cw_cbas_catalog_dialog.html',
     """ng-disabled="!getRequiredLinkType()\"""",
     ''),

    ('vending is offered by every catalog source, not only the REST ones',
     'cw_cbas_controller.js',
     """        return cwConstantsService.icebergVendingEnabled
          && cwConstantsService.vendedCredentialsCatalogSources
            .indexOf(createNewCatalogDialogScope.options.catalog_source) >= 0;""",
     """        return cwConstantsService.icebergVendingEnabled;"""),

    ('the feature flag stops hiding the option',
     'cw_constants_service.js',
     """  cwConstantsService.icebergVendingEnabled = false;""",
     """  cwConstantsService.icebergVendingEnabled = true;"""),

    ('a source in the vending list is spelled in a way nothing matches',
     'cw_constants_service.js',
     '''"S3_TABLES", "BIGLAKE_METASTORE"]''',
     '''"S3_TABLE", "BIGLAKE_METASTORE"]'''),

    # The markup half. An ng-if naming a function the scope does not have is
    # simply always false, so the option silently never appears - nothing but a
    # rendered template can catch it.
    ('the catalog checkbox is guarded by a scope function that does not exist',
     'cw_cbas_catalog_dialog.html',
     """ng-if="sourceCanVendCredentials()\"""",
     """ng-if="sourceCanVendCredential()\""""),

    ('the collection checkbox writes to a model nothing reads',
     'cw_cbas_iceberg_collection_dialog.html',
     """          ng-model="options.vendedCredentials"
          type="checkbox">""",
     """          ng-model="options.vendCredentials"
          type="checkbox">"""),

    ('a vending collection still demands a link in the form',
     'cw_cbas_iceberg_collection_dialog.html',
     """                ng-required="!options.vendedCredentials"
                ng-disabled="options.vendedCredentials\"""",
     ''),

    # Service RBAC. Every one of these produces a statement the server accepts
    # and executes - just not the grant the form described - so nothing but an
    # assertion on the statement notices.
    ('a backtick in a name is no longer escaped',
     'cw_rbac_service.js',
     """  return "`" + String(name == null ? "" : name).replace(/`/g, "``") + "`";""",
     """  return "`" + String(name == null ? "" : name) + "`";"""),

    ('an external user is granted as the local user of the same name',
     'cw_rbac_service.js',
     """  var domain = String(grantee.domain || "local").toLowerCase() === "external" ? "EXTERNAL " : "";
  return domain + "USER " + quoteId(grantee.name);""",
     """  return "USER " + quoteId(grantee.name);"""),

    ('a role grantee is written as a bare name, which means something else',
     'cw_rbac_service.js',
     """    return "ROLE " + quoteId(grantee.name);""",
     """    return quoteId(grantee.name);"""),

    ('a DDL privilege grows an ON',
     'cw_rbac_service.js',
     """    return " " + objectTypeKey + scopeClause;""",
     """    return " ON " + objectTypeKey + scopeClause;"""),

    ('an index grant drops the collections it applies to',
     'cw_rbac_service.js',
     """    return " INDEX ON ANY COLLECTION" + scopeClause;""",
     """    return " INDEX" + scopeClause;"""),

    ('a two-word privilege can be written with no object to disambiguate it',
     'cw_rbac_service.js',
     """      if (TWO_WORD_PRIVILEGES.indexOf(privilege) >= 0) {
        throw new Error(privilege + " is a privilege on an object and cannot be granted without one");
      }""",
     ''),

    ('a target form the grammar rejects is written anyway',
     'cw_rbac_service.js',
     """  if (targetsFor(objectTypeKey, isDdl).indexOf(targetKind) < 0) {
    throw new Error("a " + (isDdl ? "DDL" : "") + " privilege on " + objectTypeKey +
                    " cannot be targeted " + targetKind);
  }""",
     ''),

    ('a stored grant is revoked at the wrong scope',
     'cw_rbac_service.js',
     """  if (target.ScopeName) {
    return "SCOPE";
  }""",
     ''),

    ('ownership rows flood the list of granted privileges',
     'cw_rbac_service.js',
     """FROM Metadata.`Privilege` AS p WHERE p.Privilege != 'OWNERSHIP'""",
     """FROM Metadata.`Privilege` AS p"""),

    ('a grantee holding grants but no cluster user is dropped from the page',
     'cw_rbac_controller.js',
     """      var key = granteeKey(name, "USER", domain) + "#" + (granteeId || "");""",
     """      var key = granteeKey(name, "USER", domain) + "#" + (granteeId || "");
      if (!live) { return {id: name, domain: domain, roles: [], privileges: []}; }"""),

    ('the privileges ticked survive a change of object type',
     'cw_rbac_controller.js',
     """      if (newType !== oldType) {
        options.privileges = {};
        options.targetKind = "ANY";
        options.target.name = "";
      }""",
     ''),

    ('the RBAC page depends on the workbench again, and is blank without it',
     'cw_rbac_service.js',
     """  .factory("cwRbacService", ["$q", "$http", "cwConstantsService", cwRbacServiceFactory]);""",
     """  .factory("cwRbacService", ["$q", "$http", "cwConstantsService", "cwQueryService", cwRbacServiceFactory]);"""),

    ('a role the engine will refuse to drop is offered a confirmation anyway',
     'cw_rbac_controller.js',
     """      role.inUse = role.members.length > 0 &&""",
     """      role.inUse = false &&"""),

    ('a role whose privileges are all inherited reads as conveying nothing',
     'cw_rbac_controller.js',
     """        (role.allPrivileges.length > 0 || role.heldBuiltIns.length > 0);""",
     """        (role.privileges.length > 0 || role.heldBuiltIns.length > 0);"""),

    ('holding a built-in role reads as conveying nothing',
     'cw_rbac_controller.js',
     """        (role.allPrivileges.length > 0 || role.heldBuiltIns.length > 0);""",
     """        (role.allPrivileges.length > 0);"""),

    ('a grant to a user is written as a grant to a role of that name',
     'cw_rbac_controller.js',
     """    grantPrivilege({name: user.id, type: "USER", domain: user.domain}, granteeLabel(user),""",
     """    grantPrivilege({name: user.id, type: "ROLE"}, granteeLabel(user),"""),

    ('an external user is granted to as though they were local',
     'cw_rbac_controller.js',
     """    grantPrivilege({name: user.id, type: "USER", domain: user.domain}, granteeLabel(user),""",
     """    grantPrivilege({name: user.id, type: "USER"}, granteeLabel(user),"""),

    # The markup half. A checkbox bound to a model nothing reads simply never
    # ticks anything, and no assertion short of a rendered template sees it.
    ('the user row loses the action that grants to that user',
     'cbas_rbac.html',
     """<button class="outline" ng-click="rbacCtl.grantToUser(user)">Grant Privilege</button>""",
     ''),

    # Privileges follow the target (MB-76090).
    ('one link is offered every link privilege, whatever its kind',
     'cw_rbac_service.js',
     """    if (type.key === "LINK" && targetKind === "NAME" && linkKind && !privilege.ddl) {""",
     """    if (false) {"""),

    ('CREATE FUNCTION is offered on a link that cannot call out',
     'cw_rbac_service.js',
     """  "CREATE FUNCTION": ["HTTP"]
""",
     ''),

    ('one named object is offered DDL privileges',
     'cw_rbac_service.js',
     """    var targets = privilege.ddl ? type.ddlTargets : type.objectTargets;""",
     """    var targets = type.ddlTargets.concat(type.objectTargets);"""),

    ('DROP and ALTER read as reaching only objects not yet created again',
     'cw_rbac_service.js',
     """  return privilege === PRIVILEGES.CREATE ? "" : "every one, existing or yet to be created";""",
     """  return "on objects not yet created";"""),

    ('a tick the target no longer offers is still granted',
     'cw_rbac_controller.js',
     """          delete options.privileges[privilege];""",
     ''),

    ('a privilege already held reads as grantable',
     'cw_rbac_service.js',
     """    held[option.privilege] = (rows || []).some(function (row) {""",
     """    held[option.privilege] = false && (rows || []).some(function (row) {"""),

    ('a privilege held on one target reads as held on every other',
     'cw_rbac_service.js',
     """        return formatTarget(spec.objectType, spec.ddl, spec.targetKind, spec.target) === wanted;""",
     """        return true;"""),

    ('a tick on a privilege already held stays in the statement',
     'cw_rbac_controller.js',
     """        if (opened.scope.held[privilege]) {
          delete options.privileges[privilege];""",
     """        if (false) {"""),

    ('what is held is not looked at again when a typed target changes',
     'cw_rbac_controller.js',
     """    opened.scope.$watchGroup(["options.target.database", "options.target.scope",
                              "options.target.name", "options.target.arity"], refreshHeld);""",
     ''),

    ('a privilege already held can still be ticked',
     'cw_rbac_grant_dialog.html',
     """             ng-disabled="held[privilege.privilege]">""",
     """>"""),

    ('a user is matched against no rows of their own',
     'cw_rbac_controller.js',
     """                   user.privileges);""",
     """                   []);"""),

    # The built-in Administrator (MB-76088).
    ('the built-in Administrator loses its domain name',
     'cw_rbac_service.js',
     """  admin: "Built-in"
""",
     ''),

    ('the built-in Administrator is offered grants the engine always refuses',
     'cbas_rbac.html',
     """<span ng-if="rbacCtl.canManage && !user.unknown && !rbacCtl.isBuiltInAdmin(user)">""",
     """<span ng-if="rbacCtl.canManage && !user.unknown">"""),

    # The grant dialog's words and names (MB-76087).
    ('a blank part of the target is dropped, naming some other object',
     'cw_rbac_service.js',
     """      throw new Error("the target has no " + part);""",
     ''),

    ('the scope choices say "object" again, whatever the type',
     'cw_rbac_service.js',
     """      return "One " + noun;""",
     """      return "One object";"""),

    ('the links are listed with "Every Link", as though it were one of them',
     'cw_rbac_grant_dialog.html',
     """          <optgroup label="{{namesHeading()}}" ng-if="globalNames.length">""",
     """          <optgroup ng-if="false"></optgroup><optgroup>"""),

    ('a name picked in one scope survives moving to another',
     'cw_rbac_controller.js',
     """          opened.scope.nameOptions.indexOf(options.target.name) < 0) {
        options.target.name = "";""",
     """          false) {"""),

    ('a link is aimed at in two fields again, Scope and then Name',
     'cw_rbac_controller.js',
     """        return opened.scope.namesKnown && opened.scope.targetOptions.indexOf("NAME") >= 0;""",
     """        return false;"""),

    ('a link called ANY is taken for every link',
     'cw_rbac_controller.js',
     """        return options.targetKind === "NAME" ? "NAME:" + options.target.name : "ANY";""",
     """        return options.targetKind === "NAME" ? options.target.name : "ANY";"""),

    ('a name the list lacks can be typed again',
     'cw_rbac_controller.js',
     """      namesKnown: rbacCtl.objectNames !== null,""",
     """      namesKnown: false,"""),

    ('a failed names read leaves no way to name the target',
     'cw_rbac_controller.js',
     """      objectNames: cwRbacService.getObjectNames().catch(function () {
        return null;""",
     """      objectNames: cwRbacService.getObjectNames().catch(function () {
        return [];"""),

    ('nothing of the kind shows an empty list, unexplained',
     'cw_rbac_grant_dialog.html',
     """<div class="desc" ng-if="namesKnown && namesReady() && !nameOptions.length">""",
     """<div class="desc" ng-if="false">"""),

    ('a scoped name says there is none before its scope is chosen',
     'cw_rbac_controller.js',
     """        return options.targetKind === "NAME" || (!!options.target.database && !!options.target.scope);""",
     """        return true;"""),

                # The grantee-scoped purge. It is addressed by account, and every segment of
    # that address has to survive the trip intact.
    ('a grantee name is not encoded into its path segment',
     'cw_rbac_service.js',
     """          encodeURIComponent(grantee.id), encodeURIComponent(grantee.uuid)].join("/");""",
     """          grantee.id, encodeURIComponent(grantee.uuid)].join("/");"""),

    ('the purge names the grantee without saying which account',
     'cw_rbac_service.js',
     """          encodeURIComponent(grantee.id), encodeURIComponent(grantee.uuid)].join("/");""",
     """          encodeURIComponent(grantee.id), ""].join("/");"""),

    ('a purge that removed nothing is reported as a failure',
     'cw_rbac_controller.js',
     """          if (!removed && rows) {""",
     """          if (removed && rows) {"""),

    ('a superseded grantee is denied the purge again',
     'cbas_rbac.html',
     """<span ng-if="rbacCtl.canManage && user.unknown && user.uuid">""",
     """<span ng-if="rbacCtl.canManage && user.unknown && user.uuid && !user.superseded">"""),

    ('an orphan keeps a per-row revoke that removes more than the row',
     'cbas_rbac.html',
     """<a ng-if="rbacCtl.canManage && !user.unknown"
                     ng-click="rbacCtl.revokeGrant(user.id, grant)">revoke</a>""",
     """<a ng-if="rbacCtl.canManage"
                     ng-click="rbacCtl.revokeGrant(user.id, grant)">revoke</a>"""),

    # Who may change any of this. The tab is shown to anyone who may reach the
    # service, so these decisions are the only thing between a read-only viewer
    # and a page full of actions the engine would refuse - and between an
    # administrator who holds only a service role and a page with none.
    ('a read-only viewer is offered every action anyway',
     'cw_rbac_controller.js',
     """      rbacCtl.canManage = canManage(data.whoami, data.assignments, includedByRole);""",
     """      rbacCtl.canManage = true;"""),

    ('an administrator who holds only a service role is offered none',
     'cw_rbac_controller.js',
     """    return cwRbacService.holdsAdminServiceRole(
      rolesHeldBy(whoami, assignmentRows), includedByRole);""",
     """    return false;"""),

    ('the viewer is matched by name alone, so the other domain\'s account counts',
     'cw_rbac_controller.js',
     """        row.Assignee === whoami.id &&
        String(row.AssigneeDomain || "local").toLowerCase() ===
          String(whoami.domain || "local").toLowerCase();""",
     """        row.Assignee === whoami.id;"""),

    ('a role that was granted an administering role stops carrying it',
     'cw_rbac_service.js',
     """    return isAdminServiceRole(name) ||
      rolesIncludedBy(name, grantedRoleNamesByRole).some(isAdminServiceRole);""",
     """    return isAdminServiceRole(name);"""),

    ('a grantee is called orphaned on a user list that was never read',
     'cw_rbac_controller.js',
     """          unknown: usersReadable,""",
     """          unknown: true,"""),

        ('the viewer drops off the page when the user list is refused',
     'cw_rbac_controller.js',
     """    if (whoami) {
      var self = ensure(whoami.id, whoami.domain);
      self.unknown = false;
      self.self = true;
    }""",
     """    if (false) {
      ensure(whoami.id, whoami.domain);
    }"""),

    # Matching a grant to an account rather than to a name. Both directions are
    # wrong in their own way: one shows a dead grant as live, the other orphans
    # every external grantee on the cluster.
    ('a grant left by a deleted account is shown as the live user\'s',
     'cw_rbac_controller.js',
     """      return !!(user.uuid && granteeId && user.uuid !== granteeId);""",
     """      return false;"""),

    ('a grantee with no directory uuid is treated as a mismatch',
     'cw_rbac_controller.js',
     """      return !!(user.uuid && granteeId && user.uuid !== granteeId);""",
     """      return user.uuid !== granteeId;"""),

    ('the grant no longer says which account it was made to',
     'cw_rbac_service.js',
     """    "SELECT a.Assignee, a.AssigneeDomain, a.AssigneeId, a.GranteeType, a.AssignedRoleName " +""",
     """    "SELECT a.Assignee, a.AssigneeDomain, a.GranteeType, a.AssignedRoleName " +"""),

    ('the page gives up when the platform refuses its user list',
     'cw_rbac_service.js',
     """    }, function () {
      return query(USERS_QUERY).then(function (rows) {
        return rows.map(toUser);
      });
    });""",
     """    });"""),

    ('two rows for one name collide in the table',
     'cbas_rbac.html',
     """track by user.key""",
     """track by (user.domain + ':' + user.id)"""),

    ('a count of nothing is shown as a bare zero',
     'cbas_rbac.html',
     """            <span ng-if="user.privileges.length">{{user.privileges.length}}</span>
            <span class="grayblack-3" ng-if="!user.privileges.length">&mdash;</span>""",
     """            <span>{{user.privileges.length}}</span>"""),

    # An unreachable service. Reported as whatever the proxy put in the body, or
    # not told apart from a statement the service refused, and the administrator
    # is sent looking for a mistake they did not make.
    ('an unreachable service is reported as a refused statement',
     'cw_rbac_service.js',
     """        error.unavailable = !errors && SERVICE_DOWN_STATUSES.indexOf(error.status) >= 0;""",
     """        error.unavailable = false;"""),

    ('a statement the service refused is called unreachable',
     'cw_rbac_service.js',
     """        error.unavailable = !errors && SERVICE_DOWN_STATUSES.indexOf(error.status) >= 0;""",
     """        error.unavailable = true;"""),

    ('the tables render empty behind the unreachable message',
     'cbas_rbac.html',
     """  <div ng-if="!rbacCtl.loading && !rbacCtl.unavailable">""",
     """  <div ng-if="!rbacCtl.loading">"""),

    ('a read-only page stops saying why its actions are missing',
     'cbas_rbac.html',
     """    <p class="text-small grayblack-3 margin-bottom-half" ng-if="!rbacCtl.canManage">""",
     """    <p class="text-small grayblack-3 margin-bottom-half" ng-if="false">"""),

    ('the privilege checkbox writes to a model nothing reads',
     'cw_rbac_grant_dialog.html',
     """             ng-model="options.privileges[privilege.privilege]"
             ng-disabled""",
     """             ng-model="options.privilege[privilege.privilege]"
             ng-disabled"""),

    ('an Azure link drops Disable SSL Verify on its way to the server',
     'cw_query_service.js',
     """        formData.disableSslVerify = scope.azure_link.disable_ssl_verify;\n""",
     ''),

    ('a GCS link drops Disable SSL Verify on its way to the server',
     'cw_query_service.js',
     """      formData.disableSslVerify = scope.gcs_link.disable_ssl_verify;\n""",
     ''),

    ('editing a GCS link forgets that SSL verification was disabled',
     'cw_query_service.js',
     """      scope.gcs_link.disable_ssl_verify = !!apiData.disableSslVerify;\n""",
     ''),

    ('the Azure dialog never offers Disable SSL Verify',
     'cw_cbas_link_dialog.html',
     """        <div class="formrow" ng-if="!azureEndpointIsHttp">""",
     """        <div class="formrow" ng-if="false">"""),

    ('Azure managed identity is offered only in developer preview',
     'cw_cbas_link_dialog.html',
     """<option value="managedidentity">Managed Identity</option>""",
     """<option ng-if="isDeveloperPreview()" value="managedidentity">Managed Identity</option>"""),

    ('Azure client secret is offered only in developer preview',
     'cw_cbas_link_dialog.html',
     """<option value="clientsecret">Client Secret</option>""",
     """<option ng-if="isDeveloperPreview()" value="clientsecret">Client Secret</option>"""),

    ('editing an Azure managed identity link leaves its method blank',
     'cw_query_service.js',
     """        scope.azure_link.auth_type = "managedidentity";\n""",
     ''),

    ('editing an anonymous Azure link keeps whatever method the dialog had',
     'cw_query_service.js',
     """scope.azure_link.auth_type = "anonymous";""",
     """scope.azure_link_auth_type = "anonymous";"""),

    ('a GCS link over plain http still offers to disable SSL verification',
     'cw_cbas_link_dialog.html',
     """        <div class="formrow" ng-if="!gcsEndpointIsHttp">""",
     """        <div class="formrow" ng-if="true">"""),

    ('the items remaining in a backfill are not shown',
     'cw_query_service.js',
     """          shadow.itemsRemaining = collectionStats.itemsRemaining;
""",
     ''),

    ('a disconnected collection keeps showing its last items remaining',
     'cw_query_service.js',
     """        shadow.itemsRemaining = null;
        shadow.remaining = cwQueryService.datasetDisconnectedState;""",
     """        shadow.remaining = cwQueryService.datasetDisconnectedState;"""),

    # MB-75612: each poll asks for only part of the ingestion status, and must
    # not take what it left out for collections that stopped ingesting.
    ('a filtered poll is taken to speak for every collection',
     'cw_query_service.js',
     """    return !view.filter || statusFilters.every(function (filter) {""",
     """    return true || statusFilters.every(function (filter) {"""),

    # MB-76050: every figure on screen comes from the last full answer, so the
    # furthest-behind list, the links and the status lines never disagree.
    ('a filtered answer writes lags and progress, out of step with the other panels',
     'cw_query_service.js',
     """      updateDatasetActivity(collectionsStats, function (shadow) {""",
     """      updateDatasetShadowingProgress(collectionsStats, function (shadow) {"""),

    ('a filtered answer re-ranks the furthest-behind list',
     'cw_query_service.js',
     """        return inStatusView(view, shadow);
      });
      return;""",
     """        return inStatusView(view, shadow);
      });
      updateFurthestBehind(collectionsStats);
      return;"""),

    ('a filtered answer dates and stales the snapshot it did not replace',
     'cw_query_service.js',
     """    if (view.filter) {
      return;
    }
    state.stale = status.stale;""",
     """    state.stale = status.stale;"""),

    ('a filtered answer no longer moves the rates of the opened collections',
     'cw_query_service.js',
     """        return inStatusView(view, shadow);
      });
      return;""",
     """        return false;
      });
      return;"""),

    ('polls between full answers ask for worst=N again',
     'cw_query_service.js',
     """    return openedCollectionsView();
  }""",
     """    return openedCollectionsView() || {kind: "worst", params: {worst: furthestBehindCount()}};
  }"""),

    ('a longer furthest-behind list waits for a request rather than re-ranking the snapshot',
     'cw_query_service.js',
     """    if (lastFullStats) {
      updateFurthestBehind(lastFullStats);""",
     """    if (false) {
      updateFurthestBehind(lastFullStats);"""),

    ('an opened collection is asked for by its source collection, not its own name',
     'cw_query_service.js',
     """["collection", "id"]""",
     """["collection", "collectionName"]"""),

    ('opened collections are never asked for by name',
     'cw_query_service.js',
     """        params[filter[0]] = value;""",
     ''),

    ('the furthest-behind list is ordered by name, not by how far behind',
     'cw_query_service.js',
     """        return b.freshnessLag - a.freshnessLag || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);""",
     """        return (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);"""),

    # MB-75896: failures of the ingestion status request are shown, not swallowed.
    ('a failed ingestion status poll is swallowed again',
     'cw_query_service.js',
     """      statusFailed(readIngestionStatusError(resp));""",
     ''),

    ('a single failed poll already reads as an outage',
     'cw_query_service.js',
     """  var FAILURES_BEFORE_ERROR = 3;""",
     """  var FAILURES_BEFORE_ERROR = 1;"""),

    ('a 403 keeps polling every 5 s',
     'cw_query_service.js',
     """    if (cwQueryService.ingestionStatus.forbidden && !force &&""",
     """    if (false &&"""),

    ("the server's asOf is ignored, so stale figures read as current",
     'cw_query_service.js',
     """    var asOf = toEpochMillis(json.asOf);""",
     """    var asOf = null;"""),

    ('no links at all is taken for a failure',
     'cw_query_service.js',
     """    state.empty = status.links.length === 0;""",
     """    state.error = status.links.length === 0 ? "Ingestion status unavailable" : null;"""),

    ('a collection listed without figures is taken to be ingesting',
     'cw_query_service.js',
     """        if (collectionStats != null && !collectionStats.notIngesting) {""",
     """        if (collectionStats != null) {"""),

    ('ingestion figures are looked up by a name the catalogue does not carry',
     'cw_query_service.js',
     """    var name = shadow.id;""",
     """    var name = shadow.DatasetName;"""),

    ('collections are matched without their database',
     'cw_query_service.js',
     """    return (database ? database + "\\u0000" : "") + scope + "." + collection;""",
     """    return scope + "." + collection;"""),

    # MB-76082: empty databases hide with empty scopes, and databases are
    # spaced as scopes are.
    ('an empty database never hides',
     'cw_cbas_controller.js',
     """      return getDataverseInDatabase(database).every(qc.scopeEmpty);""",
     """      return false;"""),

    ('a database with any empty scope hides',
     'cw_cbas_controller.js',
     """      return getDataverseInDatabase(database).every(qc.scopeEmpty);""",
     """      return getDataverseInDatabase(database).some(qc.scopeEmpty);"""),

    ('a scope counts the collections of its namesakes in other databases',
     'cw_cbas_controller.js',
     """ &&
            (!dataverse.DatabaseName || shadow.DatabaseName == dataverse.DatabaseName));""",
     """);"""),

    ('the tree ignores whether a database is empty',
     'cbas.html',
     """          ng-if="!qc.databaseEmpty(database) || qc.showEmptyScopes()"
""",
     ''),

    ('the toggle still names only scopes',
     'cbas.html',
     """Show empty databases/scopes""",
     """Show empty scopes"""),

    ('an open database adds its last scope\'s margin to the gap below it',
     'cbas.html',
     """.cbas-database > section:last-child {
  margin-bottom: 0 !important;
}""",
     ''),

    ('databases are spaced more widely than scopes again',
     'cbas.html',
     '          class="text-small cbas-database"',
     '          class="text-small margin-bottom-1-5 cbas-database"'),

    # MB-76050: up to date means a lag of 0; anything more is behind, a sub-second one as "< 1s".
    ('a sub-second lag reads as up to date',
     'cw_query_service.js',
     """    return typeof freshnessLag === "number" && freshnessLag > 0;""",
     """    return typeof freshnessLag === "number" && freshnessLag >= 1000;"""),

    ('the furthest-behind list leaves out sub-second lags',
     'cw_query_service.js',
     """return isBehind(collectionsStats[key].freshnessLag); })""",
     """return collectionsStats[key].freshnessLag >= 1000; })"""),

    ('a link does not count its sub-second collections as behind',
     'cw_query_service.js',
     """    if (isBehind(freshnessLag)) {
      summary.behind++;""",
     """    if (freshnessLag >= 1000) {
      summary.behind++;"""),

    ('a sub-second time remaining reads as nothing',
     'cw_query_service.js',
     """    if (millis < 1000) {
      return "< 1s";
    }
""",
     ''),

    ('the rate is given in mutations again',
     'cw_query_service.js',
     """ + " items/sec";""",
     """ + " mutations/sec";"""),

    # MB-76050: a collection's icon pulses while it takes updates, without flicker,
    # and never over its warning or while the figures are stale.
    ('a single poll with updates already pulses, so a hovering rate flickers',
     'cw_query_service.js',
     """  var FLOW_POLLS = 2;""",
     """  var FLOW_POLLS = 1;"""),

    ('the rate each state entry reports is dropped again',
     'cw_query_service.js',
     """            "rate": rate,""",
     """            "rate": null,"""),

    ('a collection that dropped out of the status keeps pulsing',
     'cw_query_service.js',
     """        stopIngestActivity(shadow);
""",
     ''),

    ('stale figures keep pulsing',
     'cw_cbas_controller.js',
     """      return shadow.flowing === true && !status.stale && !status.error &&""",
     """      return shadow.flowing === true && !status.error &&"""),

    ('the pulse is drawn over the warning of a collection that is not ingesting',
     'cw_cbas_controller.js',
     """          shadow.remaining !== cwQueryService.datasetDisconnectedState;
    };""",
     """          true;
    };"""),

    ('one view of the tree never pulses',
     'cbas.html',
     """'ingest-flowing' : qc.isIngesting(shadow)""",
     """'ingest-flowing' : false"""),

    ('one view of the tree puts a tooltip back on the collection row',
     'cbas.html',
     """                         class="disclosure padding-left-1 ellipsis"
                         ng-class="{warning : shadow.LinkName""",
     """                         class="disclosure padding-left-1 ellipsis" uib-tooltip-html="shadow.statusText"
                         ng-class="{warning : shadow.LinkName"""),

    ('the status line gives the rate before the icon pulses, so the two disagree',
     'cw_query_service.js',
     '    shadow.flowStatus = shadow.flowing ? shadow.flowRate : "idle";',
     '    shadow.flowStatus = shadow.flowRate;'),

    ('a collection that is not ingesting keeps its last rate on the status line',
     'cw_query_service.js',
     """    // the warning already says it is not ingesting
    shadow.flowStatus = null;""",
     ''),

    ('the parts of a status run into each other',
     'cw_query_service.js',
     '    shadow.statusText = settled ? null : (parts.join(" | ") || null);',
     '    shadow.statusText = settled ? null : (parts.join(" ") || null);'),

    ('one view of the tree leaves the status off its row',
     'cbas.html',
     '{{shadow.statusText}}</em>',
     '</em>'),

    ('an up-to-date, idle collection still says so',
     'cw_query_service.js',
     '    var settled = !parts.length && shadow.freshness === "up to date" && !shadow.flowing;',
     '    var settled = false;'),

    ('an up-to-date collection taking updates shows only its name',
     'cw_query_service.js',
     '    var settled = !parts.length && shadow.freshness === "up to date" && !shadow.flowing;',
     '    var settled = !parts.length && shadow.freshness === "up to date";'),

    ('a collection that is not ingesting says nothing on its row',
     'cw_query_service.js',
     '      shadow.statusText = "not ingesting";',
     '      shadow.statusText = null;'),

    ('a backfill no longer says how far it has got',
     'cw_query_service.js',
     '      parts.push("progress " + shadow.progress + "%");',
     ''),

    ('a roll-up wraps onto more lines',
     'cbas.html',
     'margin-right-half ellipsis"',
     'margin-right-half"'),

    ('an unknown status is never muted',
     'cw_cbas_controller.js',
     """      return !!shadow.LinkName && !shadow.external && shadow.statusKnown !== true &&""",
     """      return false &&"""),

    ('every collection a full answer covers counts as known, listed or not',
     'cw_query_service.js',
     """        shadow.statusKnown = collectionStats != null;""",
     """        shadow.statusKnown = true;"""),

    ('a collection on a link that is down is muted over its warning',
     'cw_cbas_controller.js',
     """          shadow.remaining !== cwQueryService.datasetDisconnectedState &&
          qc.validated.canAccessStats()""",
     """          qc.validated.canAccessStats()"""),

    ('a user who may not see ingestion status has every icon muted for good',
     'cw_cbas_controller.js',
     """          qc.validated.canAccessStats() && !cwQueryService.ingestionStatus.forbidden;""",
     """          true;"""),

    ('the unknown status is not drawn muted',
     'cbas.html',
     """.icon.ingest-unknown {
  opacity: 0.5;
}""",
     ''),

    ('one view of the tree never mutes an unknown status',
     'cbas.html',
     """, 'ingest-unknown' : qc.isStatusUnknown(shadow)}""",
     """}"""),

    ('one view of the tree leaves the link off the source line',
     'cbas.html',
     """<span ng-if="shadow.LinkName" class="cbas-source-link">{{shadow.LinkName}} &rarr; </span>""",
     ''),

    ('reduced motion still animates',
     'cbas.html',
     """    animation: none;
    color: #2ca01c;""",
     """    color: #2ca01c;"""),

    # HTTP links. The server's PUT replaces the whole link, so a field the
    # request leaves out is not left alone but removed.
    ('an HTTP link never sends its endpoint',
     'cw_query_service.js',
     """    if (scope.http_link.endpoint) {
      formData.endpoint = scope.http_link.endpoint;
    }""",
     ''),

    ('HTTP headers are sent as an object, which a form sends as headers[name]=value',
     'cw_query_service.js',
     """      formData.headers = JSON.stringify(headers);""",
     """      formData.headers = headers;"""),

    ('editing an HTTP link never says its headers were hidden',
     'cw_query_service.js',
     """    scope.http_link.has_hidden_headers = !!apiData.headers;""",
     """    scope.http_link.has_hidden_headers = false;"""),

    ('the hidden-headers note is guarded by a flag nothing sets',
     'cw_cbas_link_dialog.html',
     """ng-if="options.http_link.has_hidden_headers\"""",
     """ng-if="options.http_link.hasHiddenHeaders\""""),

    ('CREATE FUNCTION is not offered on a link',
     'cw_rbac_service.js',
     """PRIVILEGES.CREATE_CATALOG, PRIVILEGES.CREATE_FUNCTION,""",
     """PRIVILEGES.CREATE_CATALOG,"""),

    ('CREATE FUNCTION can be written with no ON, which grants something else',
     'cw_rbac_service.js',
     """var TWO_WORD_PRIVILEGES = [PRIVILEGES.CREATE_COLLECTION, PRIVILEGES.CREATE_CATALOG,
                           PRIVILEGES.CREATE_FUNCTION];""",
     """var TWO_WORD_PRIVILEGES = [PRIVILEGES.CREATE_COLLECTION, PRIVILEGES.CREATE_CATALOG];"""),

    # The External Functions settings. The service stores what it is sent, and
    # each of these is accepted and stored wrong.
    ('the allowed hosts go back as the text typed, not a list',
     'cw_settings_controller.js',
     """      body[ALLOWED_HOSTS] = String(body[ALLOWED_HOSTS]).split(/[\\s,]+/).filter(Boolean);""",
     ''),

    ('the settings go as a form, which keeps only the first allowed host',
     'cw_settings_controller.js',
     """changes(), {mnHttp: {isNotForm: true}})""",
     """changes())"""),

    ('every option is saved, pinning today\'s defaults',
     'cw_settings_controller.js',
     """      if (functionsCtl.values[setting.name] !== loaded[setting.name]) {""",
     """      if (true) {"""),

    ('the proxy is offered again, though the config API owns it',
     'cw_settings_controller.js',
     """  {name: "externalFunctionHttpTimeout", type: "number",""",
     """  {name: "externalFunctionProxy", type: "text", label: "Proxy"},
  {name: "externalFunctionHttpTimeout", type: "number","""),

    ('the settings no longer say what they do',
     'cbas_settings.html',
     """uib-tooltip="{{setting.help}}" tooltip-placement="auto right">""",
     """tooltip-placement="auto right">"""),

    ('the settings tab leaves its tooltips to whichever page loaded them first',
     'cbas_settings.js',
     """angular.module("cwCbasSettings", [uiRouter, uiBootstrap])""",
     """angular.module("cwCbasSettings", [uiRouter])"""),

    ('an older service is offered the external functions form',
     'cw_settings_controller.js',
     """functionsCtl.unsupported = !resp.data || !(ENABLED in resp.data);""",
     """functionsCtl.unsupported = false;"""),

    ('an empty furthest-behind list claims nothing is behind though no lag was reported',
     'cw_query_service.js',
     """cwQueryService.freshnessKnown = !keys.length || keys.some(function (key) {""",
     """cwQueryService.freshnessKnown = true || keys.some(function (key) {"""),

    ('external functions switched off are never warned about',
     'cw_settings_controller.js',
     """return functionsCtl.values !== null && !loaded[ENABLED];""",
     """return false;"""),

    ('the disabled warning follows the unsaved box, not what is stored',
     'cw_settings_controller.js',
     """return functionsCtl.values !== null && !loaded[ENABLED];""",
     """return functionsCtl.values !== null && !functionsCtl.values[ENABLED];"""),

    ('the disabled warning names a method the controller does not have',
     'cbas_settings.html',
     """ng-if="functionsCtl.isDisabled()\"""",
     """ng-if="functionsCtl.disabled()\""""),

    ('a size typed back unchanged is saved, pinning today\'s default',
     'cw_settings_controller.js',
     """loaded[setting.name] = setting.type === "size" && value != null ? String(value) : value;""",
     """loaded[setting.name] = value;"""),

    ('the loopback box writes an option the service does not have',
     'cw_settings_controller.js',
     """{name: "externalFunctionAllowLoopback", type: "checkbox",""",
     """{name: "externalFunctionAllowLoopbacks", type: "checkbox","""),

    ('a save leaves the page showing what was typed, not what was stored',
     'cw_settings_controller.js',
     """{mnHttp: {isNotForm: true}}).then(load, fail);""",
     """{mnHttp: {isNotForm: true}}).then(null, fail);"""),

    ('a collection a sparse answer leaves out is taken as disconnected',
     'cw_query_service.js',
     """        if (collectionStats == null && linkDefaults && linkDefaults.hasOwnProperty(shadow.LinkName)) {
          collectionStats = linkDefaults[shadow.LinkName];
        }\n""",
     ''),

    ('a listed disconnected collection is taken as caught up under its link\'s default',
     'cw_query_service.js',
     """        if (collectionStats == null && linkDefaults && linkDefaults.hasOwnProperty(shadow.LinkName)) {""",
     """        if (linkDefaults && linkDefaults.hasOwnProperty(shadow.LinkName)) {"""),

    ('a link whose default stands for no collection still vouches for those it leaves out',
     'cw_query_service.js',
     """!(dflt.count > 0)""",
     """!(dflt.count >= 0)"""),

    ('the full poll stops asking for the sparse form',
     'cw_query_service.js',
     """      return {kind: "full", params: {sparse: "true"}};""",
     """      return {kind: "full", params: {}};"""),

    ('a filtered poll asks for the sparse form too',
     'cw_query_service.js',
     """    var params = {};
    statusFilters.forEach(function (filter) {""",
     """    var params = {sparse: "true"};
    statusFilters.forEach(function (filter) {"""),
]


def mutate(cbas_ui, filename, old, new):
    """Copy the cbas-ui tree with one change applied; None if the text is gone."""
    root = os.path.join(tempfile.mkdtemp(), 'cbas-ui')
    shutil.copytree(cbas_ui, root)
    path = os.path.join(root, filename)
    with open(path, encoding='utf-8') as fh:
        text = fh.read()
    if old not in text:
        shutil.rmtree(os.path.dirname(root))
        return None
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(text.replace(old, new, 1))
    return root


def main():
    parser = test_cbas_dialogs.add_arguments(argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter))
    args = parser.parse_args()

    if not test_cbas_dialogs.check_cbas_ui(args.cbas_ui):
        return 1

    cases = []
    with test_cbas_dialogs.browser() as instance:
        # The real tree has to pass first. Without this a mutation that fails
        # for some unrelated reason would still be reported as detected.
        started = time.time()
        baseline = [name for name, failure, _ in
                    test_cbas_dialogs.run(instance, args.cbas_ui)
                    if failure]
        cases.append(('unmodified tree passes',
                      'these cases fail before any mutation:\n  ' + '\n  '.join(baseline)
                      if baseline else None,
                      time.time() - started))

        for name, filename, old, new in MUTATIONS:
            started = time.time()
            root = mutate(args.cbas_ui, filename, old, new)
            if root is None:
                cases.append((name, f'this mutation no longer applies: the text it '
                                    f'replaces is gone from {filename}. Update it, or '
                                    f'it is testing nothing.', time.time() - started))
                continue
            try:
                failures = [case for case, failure, _ in
                            test_cbas_dialogs.run(instance, root) if failure]
            finally:
                shutil.rmtree(os.path.dirname(root))
            cases.append((name,
                          None if failures else 'no case failed; this breakage would ship',
                          time.time() - started))

    failed = 0
    for name, failure, _ in cases:
        if failure:
            failed += 1
            print(f'FAIL  {name}')
            for line in failure.splitlines():
                print(f'      {line}')
        else:
            print(f'ok    caught: {name}')

    if args.junit_xml:
        junit_xml.write(args.junit_xml, 'ui.cbas_mutations', cases)

    print()
    if failed:
        print(f'{failed} of {len(cases)} mutations went undetected')
        return 1
    print(f'all {len(cases) - 1} mutations detected')
    return 0


if __name__ == '__main__':
    sys.exit(main())
