namespace MediaBrowser.Media;

[JsonConverter(typeof(JsonStringEnumConverter<ReencodeState>))]
public enum ReencodeState
{
    Running,
    Succeeded,
    Failed
}

[ExcludeFromCodeCoverage(Justification = "POCO")]
public record ReencodeStatus
{
    /// <summary>
    /// The media that is (or was) re-encoded, when re-encoding media. It is deleted once the re-encode succeeds.
    /// </summary>
    [JsonPropertyName("mediaId"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? MediaId { get; init; }

    /// <summary>
    /// The import file that is (or was) re-encoded, when re-encoding an import file.
    /// It is moved into the deleted directory once the re-encode succeeds.
    /// </summary>
    [JsonPropertyName("fileName"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? FileName { get; init; }

    [JsonPropertyName("state")]
    public required ReencodeState State { get; init; }

    /// <summary>From 0 to 1, when ffmpeg reports it.</summary>
    [JsonPropertyName("progress")]
    public double? Progress { get; init; }

    /// <summary>The media that replaced <see cref="MediaId"/>, once the re-encode succeeded.</summary>
    [JsonPropertyName("newMediaId"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? NewMediaId { get; init; }

    /// <summary>The import file written next to <see cref="FileName"/>, once the re-encode succeeded.</summary>
    [JsonPropertyName("newFileName"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? NewFileName { get; init; }

    [JsonPropertyName("error")]
    public string? Error { get; init; }

    [JsonPropertyName("startedOn")]
    public required DateTime StartedOn { get; init; }

    [JsonPropertyName("completedOn")]
    public DateTime? CompletedOn { get; init; }

    /// <summary>
    /// While running: when the re-encode is stopped if it has not finished.
    /// Once finished: when this status is forgotten.
    /// </summary>
    [JsonPropertyName("expiresOn")]
    public required DateTime ExpiresOn { get; init; }
}
