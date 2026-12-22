using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace QaNxt.Application.Testing;

/// <summary>
/// A WSDL 1.1 service description read into documented operations: one per operation of the first
/// SOAP binding, each a POST of a SOAP envelope to the address the service declares.
/// </summary>
/// <remarks>
/// <para>
/// The request is built from the schema the description carries. An operation whose input requires
/// an element (no <c>minOccurs="0"</c>) that has no <c>default</c> or <c>fixed</c> value is not sent,
/// for the same reason a REST path with no example is not: an invented value tests nothing but a
/// fault. An optional element is left out. A successful answer is a 200 carrying the operation's
/// response element, which a SOAP fault does not.
/// </para>
/// <para>
/// SOAP has no method that says whether a call changes data. An operation named as a read
/// (Get, List, Find, Search, Query, Check, Validate, Lookup, Read, Describe, Count) is treated as one.
/// Every other operation is treated as a write, skipped unless writes are allowed, and the notes say
/// so. Only the service's own path is used: a test always goes to the application under test.
/// </para>
/// <para>
/// The document is parsed with DTDs prohibited and no resolver, so a description cannot make the
/// platform read a file or fetch an address.
/// </para>
/// </remarks>
public static partial class ApiDocument
{
    private static readonly XNamespace WsdlNs = "http://schemas.xmlsoap.org/wsdl/";
    private static readonly XNamespace Soap11 = "http://schemas.xmlsoap.org/wsdl/soap/";
    private static readonly XNamespace Soap12 = "http://schemas.xmlsoap.org/wsdl/soap12/";
    private static readonly XNamespace Xsd = "http://www.w3.org/2001/XMLSchema";
    private static readonly Regex ReadName = new(@"^(get|list|find|search|query|check|validate|lookup|read|describe|count)", RegexOptions.IgnoreCase);

    private static ApiDocumentModel Wsdl(string text)
    {
        XDocument doc;
        try
        {
            using var reader = XmlReader.Create(new StringReader(text),
                new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null });
            doc = XDocument.Load(reader);
        }
        catch (XmlException e) { throw new FormatException($"The document starts like XML but is not well formed: {e.Message}"); }

        var definitions = doc.Root;
        if (definitions is null || definitions.Name != WsdlNs + "definitions")
            throw new FormatException(definitions?.Name.Namespace == "http://www.w3.org/ns/wsdl"
                ? "The document is WSDL 2.0. Only WSDL 1.1 is read."
                : "The document is XML but not a WSDL 1.1 description: its root is not wsdl:definitions.");
        var notes = new List<string>();
        var title = (string?)definitions.Attribute("name");

        static string Local(string? qualified) => qualified is null ? string.Empty : qualified.Contains(':') ? qualified[(qualified.IndexOf(':') + 1)..] : qualified;

        // The first port with a SOAP address decides the binding and the path.
        XElement? port = null; XNamespace soap = Soap11;
        foreach (var candidate in definitions.Elements(WsdlNs + "service").Elements(WsdlNs + "port"))
        {
            if (candidate.Element(Soap11 + "address") is not null) { port = candidate; soap = Soap11; break; }
            if (candidate.Element(Soap12 + "address") is not null) { port = candidate; soap = Soap12; break; }
        }
        if (port is null) throw new FormatException("The description declares no service port with a SOAP address, so there is nowhere to send a request.");
        var location = (string?)port.Element(soap + "address")!.Attribute("location") ?? "/";
        var path = Uri.TryCreate(location, UriKind.Absolute, out var absolute) ? absolute.PathAndQuery : location.StartsWith('/') ? location : "/" + location;
        if (absolute is not null) notes.Add($"The service declares {absolute.Scheme}://{absolute.Authority}. Its path, {path}, is sent to the application under test.");

        var binding = definitions.Elements(WsdlNs + "binding").FirstOrDefault(b => (string?)b.Attribute("name") == Local((string?)port.Attribute("binding")))
            ?? throw new FormatException($"The port names the binding \"{Local((string?)port.Attribute("binding"))}\", which the description does not contain.");
        var portType = definitions.Elements(WsdlNs + "portType").FirstOrDefault(p => (string?)p.Attribute("name") == Local((string?)binding.Attribute("type")));
        var style = (string?)binding.Element(soap + "binding")?.Attribute("style") ?? "document";
        var targetNs = (string?)definitions.Attribute("targetNamespace") ?? string.Empty;
        var schemas = definitions.Elements(WsdlNs + "types").Elements(Xsd + "schema").ToList();

        XElement? SchemaElement(string name) => schemas.SelectMany(s => s.Elements(Xsd + "element")).FirstOrDefault(e => (string?)e.Attribute("name") == name);
        XElement? ComplexType(string name) => schemas.SelectMany(s => s.Elements(Xsd + "complexType")).FirstOrDefault(e => (string?)e.Attribute("name") == name);
        string ElementNs(string name) => (string?)schemas.FirstOrDefault(s => s.Elements(Xsd + "element").Any(e => (string?)e.Attribute("name") == name))?.Attribute("targetNamespace") ?? targetNs;

        // The children an element requires, and the value each must carry: (missing, children markup).
        (string? Missing, string Children) Children(XElement element)
        {
            var type = element.Element(Xsd + "complexType")
                ?? ((string?)element.Attribute("type") is { } typeName ? ComplexType(Local(typeName)) : null);
            if (type is null) return (null, string.Empty);
            var parts = new List<string>();
            foreach (var child in type.Descendants(Xsd + "element"))
            {
                if ((string?)child.Attribute("minOccurs") == "0") continue;
                var name = (string?)child.Attribute("name") ?? Local((string?)child.Attribute("ref"));
                var value = (string?)child.Attribute("fixed") ?? (string?)child.Attribute("default");
                if (value is null) return ($"the element \"{name}\"", string.Empty);
                parts.Add($"<{name}>{System.Security.SecurityElement.Escape(value)}</{name}>");
            }
            return (null, string.Concat(parts));
        }

        var operations = new List<ApiDocumentOperation>();
        var writes = new List<string>();
        foreach (var bound in binding.Elements(WsdlNs + "operation"))
        {
            var name = (string?)bound.Attribute("name") ?? string.Empty;
            var action = (string?)bound.Element(soap + "operation")?.Attribute("soapAction") ?? string.Empty;
            var abstractOp = portType?.Elements(WsdlNs + "operation").FirstOrDefault(o => (string?)o.Attribute("name") == name);
            XElement? Message(string direction) => (string?)abstractOp?.Element(WsdlNs + direction)?.Attribute("message") is { } m
                ? definitions.Elements(WsdlNs + "message").FirstOrDefault(x => (string?)x.Attribute("name") == Local(m)) : null;
            var input = Message("input");
            var output = Message("output");

            string? missing = null; string bodyXml;
            if (style == "rpc")
            {
                var required = input?.Elements(WsdlNs + "part").FirstOrDefault();
                missing = required is null ? null : $"the part \"{(string?)required.Attribute("name")}\"";
                bodyXml = $"<tns:{name} xmlns:tns=\"{System.Security.SecurityElement.Escape(targetNs)}\"/>";
            }
            else
            {
                var elementName = Local((string?)input?.Elements(WsdlNs + "part").FirstOrDefault()?.Attribute("element"));
                var element = elementName.Length == 0 ? null : SchemaElement(elementName);
                if (element is null) { missing = $"a schema element for the input of {name}"; bodyXml = string.Empty; }
                else
                {
                    var (needs, children) = Children(element);
                    missing = needs;
                    bodyXml = $"<tns:{elementName} xmlns:tns=\"{System.Security.SecurityElement.Escape(ElementNs(elementName))}\">{children}</tns:{elementName}>";
                }
            }
            var envelopeNs = soap == Soap12 ? "http://www.w3.org/2003/05/soap-envelope" : "http://schemas.xmlsoap.org/soap/envelope/";
            var envelope = $"<?xml version=\"1.0\" encoding=\"utf-8\"?><soap:Envelope xmlns:soap=\"{envelopeNs}\"><soap:Body>{bodyXml}</soap:Body></soap:Envelope>";
            var responseElement = style == "rpc" ? name + "Response"
                : Local((string?)output?.Elements(WsdlNs + "part").FirstOrDefault()?.Attribute("element")) is { Length: > 0 } outName ? outName : name + "Response";
            var isWrite = !ReadName.IsMatch(name);
            if (isWrite) writes.Add(name);
            operations.Add(new ApiDocumentOperation(
                "POST", path, name, missing is null ? path : null, missing, 200, missing is null ? envelope : null, null,
                RequiresAuthentication: false, ResponseIsJson: false, Writes: isWrite,
                RequestContentType: soap == Soap12 ? $"application/soap+xml; charset=utf-8; action=\"{action}\"" : "text/xml; charset=utf-8",
                Headers: soap == Soap12 ? null : new Dictionary<string, string> { ["SOAPAction"] = $"\"{action}\"" },
                ResponseMustContain: responseElement));
        }
        if (writes.Count > 0)
            notes.Add($"SOAP does not say which operations change data. {string.Join(", ", writes)} {(writes.Count == 1 ? "is" : "are")} treated as {(writes.Count == 1 ? "a write" : "writes")} by name.");
        return new ApiDocumentModel(soap == Soap12 ? "WSDL 1.1 (SOAP 1.2)" : "WSDL 1.1 (SOAP 1.1)", title, operations, notes);
    }
}
